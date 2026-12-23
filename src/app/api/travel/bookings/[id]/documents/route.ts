import { extname } from "node:path";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { MAX_DOCUMENT_BYTES, removePrivateDocument, savePrivateDocument } from "@/lib/payment-storage";
import { DRAFT_STATUS, serializeDocument } from "@/lib/travel";
import { MAX_TRAVEL_DOCUMENT_COUNT, isApprovalDocumentKind, isTravelDocumentKind, validateTravelFile } from "@/lib/travel-documents";

type RouteContext = { params: Promise<{ id: string }> };

// Upload evidence to a draft booking. Shared evidence has no expenseId; evidence for one traveler
// allocation is bound to that expense (and its project). File is validated by size, count,
// extension, content type, and signature, then stored under a random private key.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission("travel:draft");
  if ("response" in access) return access.response;
  const { id } = await context.params;
  const booking = await db.travelBooking.findUnique({
    where: { id },
    select: { id: true, createdById: true, status: true, expenses: { select: { id: true } }, _count: { select: { documents: true } } },
  });
  if (!booking || booking.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);
  if (booking.status !== DRAFT_STATUS) return jsonError("Evidence can only be changed while the booking is a draft.", 409);
  if (booking._count.documents >= MAX_TRAVEL_DOCUMENT_COUNT) return jsonError("This booking has reached its evidence count limit.", 400);

  let form: FormData;
  try { form = await request.formData(); } catch { return jsonError("The uploaded form data could not be read.", 400); }
  const rawKind = form.get("kind");
  if (!isTravelDocumentKind(rawKind)) return jsonError("Choose a valid evidence type.", 400);
  const expenseIdValue = form.get("expenseId");
  const expenseId = typeof expenseIdValue === "string" && expenseIdValue.trim() ? expenseIdValue.trim() : null;
  if (expenseId && !booking.expenses.some((expense) => expense.id === expenseId)) {
    return jsonError("The selected traveler row does not belong to this booking.", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) return jsonError("Choose a file to upload.", 400);
  if (file.size < 1 || file.size > MAX_DOCUMENT_BYTES) return jsonError(`Files must be no larger than ${Math.floor(MAX_DOCUMENT_BYTES / 1024 / 1024)} MB.`, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = validateTravelFile(file.name, file.type || "application/octet-stream", bytes);
  if (!mimeType) return jsonError("Unsupported file. Upload a PDF, XLS, XLSX, JPG/JPEG, or PNG with a matching file type.", 400);
  if (isApprovalDocumentKind(rawKind)) {
    if (mimeType !== "application/pdf") return jsonError("The approval document must be a PDF.", 400);
    if (expenseId) return jsonError("The approval document applies to the whole booking, not one traveler.", 400);
  }

  let storageKey: string | null = null;
  try {
    storageKey = await savePrivateDocument(bytes, extname(file.name).toLowerCase());
    const { ip, userAgent } = auditContext(request);
    const saved = await db.$transaction(async (tx) => {
      const document = await tx.travelDocument.create({
        data: {
          bookingId: id,
          expenseId,
          kind: rawKind,
          filename: file.name.slice(0, 180),
          storageKey: storageKey!,
          mimeType,
          sizeBytes: bytes.byteLength,
          uploadedById: access.user.id,
        },
      });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_DOCUMENT_UPLOADED",
        entityType: "TRAVEL_DOCUMENT",
        entityId: document.id,
        // No storage key or path recorded; only non-sensitive metadata.
        newValue: { bookingId: id, expenseId, kind: document.kind, mimeType, sizeBytes: document.sizeBytes },
        ip,
        userAgent,
      });
      return document;
    });
    return NextResponse.json(serializeDocument(saved), { status: 201 });
  } catch (error) {
    if (storageKey) {
      try { await removePrivateDocument(storageKey); } catch (cleanupError) { console.error("Unable to clean up an unreferenced travel upload.", cleanupError); }
    }
    console.error("Unable to store a travel document.", error);
    return jsonError("The document could not be stored. Please try again.", 500);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const access = await requirePermission("travel:draft");
  if ("response" in access) return access.response;
  const { id } = await context.params;
  const documentId = new URL(request.url).searchParams.get("documentId");
  if (!documentId) return jsonError("Document ID is required.", 400);
  const document = await db.travelDocument.findFirst({
    where: { id: documentId, bookingId: id, booking: { createdById: access.user.id, status: DRAFT_STATUS } },
  });
  if (!document) return jsonError("Document not found.", 404);
  const { ip, userAgent } = auditContext(request);
  await db.$transaction(async (tx) => {
    await tx.travelDocument.delete({ where: { id: document.id } });
    await recordAudit(tx, {
      actorId: access.user.id,
      actorName: access.user.fullName,
      action: "TRAVEL_DOCUMENT_REMOVED",
      entityType: "TRAVEL_DOCUMENT",
      entityId: document.id,
      previousValue: { bookingId: id, kind: document.kind, mimeType: document.mimeType, sizeBytes: document.sizeBytes },
      newValue: { removed: true },
      ip,
      userAgent,
    });
  });
  try {
    await removePrivateDocument(document.storageKey);
  } catch (error) {
    console.error("Travel document metadata removed but private file cleanup failed.", error);
    return jsonError("The document record was removed, but its stored file needs administrator cleanup.", 500);
  }
  return NextResponse.json({ ok: true });
}
