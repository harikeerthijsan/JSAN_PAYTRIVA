import { NextResponse } from "next/server";
import { Prisma, TravelRefundStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, refundReceiptSchema, refundReceivedTotal, serializeRefund, dateOrNull } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; refundId: string }> };

// Record a (partial or full) refund receipt and recompute received status. "Reconciled" is not set
// here — it depends on unresolved DR-F4 and stays a separate, blocked classification.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = refundReceiptSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id, refundId } = await context.params;

  const { ip, userAgent } = auditContext(request);
  const result = await db.$transaction(async (tx) => {
    const refund = await tx.travelRefund.findUnique({ where: { id: refundId }, include: { receipts: true, booking: { select: { id: true, createdById: true } } } });
    if (!refund || refund.bookingId !== id || refund.booking.createdById !== access.user.id) return { error: jsonError("Refund not found.", 404) };
    if (parsed.data.currencyCode.toUpperCase() !== refund.currencyCode.toUpperCase()) return { error: jsonError("Receipt currency must match the refund currency.", 422) };
    await tx.travelRefundReceipt.create({
      data: { refundId, amount: new Prisma.Decimal(parsed.data.amount), currencyCode: parsed.data.currencyCode.toUpperCase(), receivedDate: dateOrNull(parsed.data.receivedDate || undefined), reference: parsed.data.reference?.trim() || null, createdById: access.user.id },
    });
    const refreshed = await tx.travelRefund.findUniqueOrThrow({ where: { id: refundId }, include: { receipts: true } });
    const received = refundReceivedTotal(refreshed.receipts);
    const expected = refreshed.expectedAmount ?? null;
    const status = expected && received.greaterThanOrEqualTo(expected)
      ? TravelRefundStatus.RECEIVED
      : received.greaterThan(0) ? TravelRefundStatus.PARTIALLY_RECEIVED : TravelRefundStatus.EXPECTED;
    const updated = await tx.travelRefund.update({ where: { id: refundId }, data: { status }, include: { receipts: true } });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_REFUND_RECEIPT_ADDED",
      entityType: "TRAVEL_REFUND", entityId: refundId, newValue: { receivedTotal: received.toString(), status }, ip, userAgent,
    });
    return { updated };
  });
  if ("error" in result) return result.error;
  return NextResponse.json(serializeRefund(result.updated), { status: 201 });
}
