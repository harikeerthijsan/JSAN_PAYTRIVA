import { NextResponse } from "next/server";
import { TravelBillingStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, billingSchema, serializeExpenseFinance } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; expenseId: string }> };

// Record billing status independently of charging and reconciliation. Recording a charge/allocation
// never changes this; the formal "billed" definition (DR-F3) remains pending and is noted in the UI.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = billingSchema.safeParse(body);
  if (!parsed.success) return jsonError("Provide a valid billing status.", 400);
  const { id, expenseId } = await context.params;

  const expense = await db.travelExpense.findUnique({ where: { id: expenseId }, include: { booking: { select: { id: true, createdById: true } } } });
  if (!expense || expense.bookingId !== id || expense.booking.createdById !== access.user.id) return jsonError("Traveler expense not found.", 404);

  const billed = parsed.data.status === "BILLED";
  const { ip, userAgent } = auditContext(request);
  const updated = await db.$transaction(async (tx) => {
    const result = await tx.travelExpense.update({
      where: { id: expenseId },
      data: {
        billingStatus: billed ? TravelBillingStatus.BILLED : TravelBillingStatus.NOT_BILLED,
        billedAt: billed ? new Date() : null,
        billedById: billed ? access.user.id : null,
      },
    });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_EXPENSE_BILLING_UPDATED",
      entityType: "TRAVEL_EXPENSE", entityId: expenseId, newValue: { billingStatus: result.billingStatus }, ip, userAgent,
    });
    return result;
  });
  return NextResponse.json(serializeExpenseFinance(updated));
}
