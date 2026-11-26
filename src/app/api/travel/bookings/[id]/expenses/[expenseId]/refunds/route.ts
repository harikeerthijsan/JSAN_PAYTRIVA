import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, refundSchema, serializeRefund } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; expenseId: string }> };

// Create an expected refund for a traveler expense. Receipts are recorded separately so expected,
// received, and (pending DR-F4) reconciled remain distinct. A refund never changes AP state.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = refundSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id, expenseId } = await context.params;

  const expense = await db.travelExpense.findUnique({ where: { id: expenseId }, include: { booking: { select: { id: true, createdById: true } } } });
  if (!expense || expense.bookingId !== id || expense.booking.createdById !== access.user.id) return jsonError("Traveler expense not found.", 404);

  const { ip, userAgent } = auditContext(request);
  const refund = await db.$transaction(async (tx) => {
    const created = await tx.travelRefund.create({
      data: {
        bookingId: id,
        expenseId,
        expectedAmount: parsed.data.expectedAmount ? new Prisma.Decimal(parsed.data.expectedAmount) : null,
        currencyCode: parsed.data.currencyCode.toUpperCase(),
        createdById: access.user.id,
      },
      include: { receipts: true },
    });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_REFUND_EXPECTED",
      entityType: "TRAVEL_REFUND", entityId: created.id, newValue: { expenseId, currencyCode: created.currencyCode }, ip, userAgent,
    });
    return created;
  });
  return NextResponse.json(serializeRefund(refund), { status: 201 });
}
