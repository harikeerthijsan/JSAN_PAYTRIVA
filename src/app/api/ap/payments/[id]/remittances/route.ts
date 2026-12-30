import { extname } from "node:path";
import { NextResponse } from "next/server";
import { DocumentKind, PaymentStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { MAX_DOCUMENT_BYTES, removePrivateDocument, savePrivateDocument } from "@/lib/payment-storage";
import { validatePaymentProof } from "@/lib/payment-proof-validation";

type RouteContext = { params: Promise<{ id: string }> };
class RemittanceConflict extends Error {}

export async function POST(request: Request, context: RouteContext) {
  const auth = await requirePermission("ap:access");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  const form = await request.formData().catch(() => null);
  const file = form?.get("proof");
  if (!(file instanceof File) || file.size < 1 || file.size > MAX_DOCUMENT_BYTES) return jsonError(`Choose a payment proof up to ${Math.floor(MAX_DOCUMENT_BYTES / 1024 / 1024)} MB.`, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = validatePaymentProof(file.name, file.type || "application/octet-stream", bytes);
  if (!mimeType) return jsonError("Payment proof must be a valid PDF, JPG/JPEG, or PNG file.", 400);
  let storageKey: string | null = null;
  try {
    const payment = await db.paymentRequest.findUnique({ where: { id }, select: { status: true, paymentConfirmation: { select: { id: true } } } });
    if (!payment || payment.status !== PaymentStatus.PAID || !payment.paymentConfirmation) return jsonError("A recorded payment is required before adding remittance.", 409);
    storageKey = await savePrivateDocument(bytes, extname(file.name).toLowerCase());
    const document = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${id} AND "status" = 'PAID' FOR UPDATE`;
      if (!locked.length) throw new RemittanceConflict("The payment status changed. Refresh and try again.");
      const confirmation = await tx.paymentConfirmation.findUnique({ where: { requestId: id }, select: { id: true } });
      if (!confirmation) throw new RemittanceConflict("The payment confirmation is no longer available.");
      const count = await tx.paymentDocument.count({ where: { requestId: id, kind: DocumentKind.PAYMENT_PROOF } });
      if (count >= 20) throw new RemittanceConflict("This payment already has 20 remittance documents.");
      const saved = await tx.paymentDocument.create({ data: { requestId: id, ownerId: auth.user.id, kind: DocumentKind.PAYMENT_PROOF, filename: file.name.slice(0, 180), storageKey: storageKey!, mimeType, sizeBytes: bytes.byteLength }, select: { id: true, filename: true, mimeType: true, sizeBytes: true, kind: true, createdAt: true } });
      await tx.paymentConfirmation.updateMany({ where: { id: confirmation.id, proofDocumentId: null }, data: { proofDocumentId: saved.id } });
      await tx.paymentRequestHistory.create({ data: { requestId: id, actorId: auth.user.id, action: "PAYMENT_REMITTANCE_ADDED", fromStatus: PaymentStatus.PAID, toStatus: PaymentStatus.PAID, description: "Payment remittance document added by Accounts Payable." } });
      await recordAudit(tx, { actorId: auth.user.id, actorName: auth.user.fullName, action: "PAYMENT_REMITTANCE_ADDED", entityType: "PAYMENT_DOCUMENT", entityId: saved.id, newValue: { requestId: id, mimeType, sizeBytes: bytes.byteLength }, ...auditContext(request) });
      return saved;
    });
    return NextResponse.json({ document }, { status: 201 });
  } catch (error) {
    if (storageKey) try { await removePrivateDocument(storageKey); } catch (cleanupError) { console.error("Remittance cleanup failed.", cleanupError); }
    if (error instanceof RemittanceConflict) return jsonError(error.message, 409);
    console.error("Unable to upload remittance.", error);
    return jsonError("The remittance could not be uploaded. Please retry.", 500);
  }
}
