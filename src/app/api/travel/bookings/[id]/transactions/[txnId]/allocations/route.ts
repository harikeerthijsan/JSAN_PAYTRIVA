import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, READ_PAYMENT_ACCOUNT, addAllocationSchema, serializeTransaction } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; txnId: string }> };
const txInclude = { allocations: true, paymentConfirmation: true };

// Add an allocation to an existing transaction. Runs serializable and re-sums existing allocations
// so concurrent writes cannot overallocate the transaction (the loser fails with 409).
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  const canReadAccount = access.user.permissions.includes(READ_PAYMENT_ACCOUNT);
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = addAllocationSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;
  const { id, txnId } = await context.params;
  const { ip, userAgent } = auditContext(request);

  try {
    const result = await db.$transaction(async (tx) => {
      const transaction = await tx.travelPaymentTransaction.findUnique({
        where: { id: txnId },
        include: { allocations: true, booking: { select: { id: true, createdById: true, expenses: { select: { id: true } } } } },
      });
      if (!transaction || transaction.bookingId !== id || transaction.booking.createdById !== access.user.id) return { error: jsonError("Travel transaction not found.", 404) };
      if (!transaction.booking.expenses.some((expense) => expense.id === input.expenseId)) return { error: jsonError("That traveler row does not belong to this booking.", 400) };
      if (input.currencyCode.toUpperCase() !== transaction.currencyCode.toUpperCase()) {
        return { error: NextResponse.json({ error: "Cross-currency allocation is blocked.", blocker: { code: "cross_currency", message: "Allocations must use the transaction currency. Cross-currency allocation rules are pending Finance approval." } }, { status: 422 }) };
      }
      const allocated = transaction.allocations.reduce((sum, allocation) => sum.plus(allocation.amount), new Prisma.Decimal(0));
      const next = allocated.plus(new Prisma.Decimal(input.amount));
      if (next.greaterThan(transaction.amount)) return { error: jsonError("This allocation would exceed the transaction amount.", 422) };
      await tx.travelPaymentAllocation.create({
        data: { transactionId: txnId, expenseId: input.expenseId, amount: new Prisma.Decimal(input.amount), currencyCode: input.currencyCode.toUpperCase(), createdById: access.user.id },
      });
      await recordAudit(tx, {
        actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_ALLOCATION_ADDED",
        entityType: "TRAVEL_PAYMENT_TRANSACTION", entityId: txnId,
        newValue: { expenseId: input.expenseId, allocatedTotal: next.toString() }, ip, userAgent,
      });
      const refreshed = await tx.travelPaymentTransaction.findUniqueOrThrow({ where: { id: txnId }, include: txInclude });
      return { refreshed };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if ("error" in result) return result.error;
    return NextResponse.json(serializeTransaction(result.refreshed, canReadAccount), { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return jsonError("A concurrent allocation changed this transaction. Refresh and retry.", 409);
    console.error("Travel allocation failed.", error);
    return jsonError("The allocation could not be recorded. Please try again.", 500);
  }
}
