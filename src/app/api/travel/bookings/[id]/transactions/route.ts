import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, READ_PAYMENT_ACCOUNT, transactionSchema, serializeTransaction, dateOrNull } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string }> };
const txInclude = { allocations: true, paymentConfirmation: true };

// Record one actual external payment / Pleo transaction and (optionally) allocate it across
// traveler expenses in a single atomic, serializable write. Retry-safe via (booking, clientRequestId).
// Never creates a payment request, transfer, or AP state change.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  const canReadAccount = access.user.permissions.includes(READ_PAYMENT_ACCOUNT);
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = transactionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;
  const { id } = await context.params;

  const booking = await db.travelBooking.findUnique({ where: { id }, select: { id: true, createdById: true, expenses: { select: { id: true } } } });
  if (!booking || booking.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);

  // Idempotent replay.
  const existing = await db.travelPaymentTransaction.findFirst({ where: { bookingId: id, clientRequestId: input.clientRequestId }, include: txInclude });
  if (existing) return NextResponse.json(serializeTransaction(existing, canReadAccount), { status: 200 });

  const expenseIds = new Set(booking.expenses.map((expense) => expense.id));
  const allocations = input.allocations ?? [];
  const txnCurrency = input.currencyCode.toUpperCase();
  for (const allocation of allocations) {
    if (!expenseIds.has(allocation.expenseId)) return jsonError("An allocation targets a traveler row that does not belong to this booking.", 400);
    // Cross-currency allocation rules are unresolved; allocations must be in the transaction currency.
    if (allocation.currencyCode.toUpperCase() !== txnCurrency) {
      return NextResponse.json({ error: "Cross-currency allocation is blocked.", blocker: { code: "cross_currency", message: "Allocations must use the transaction currency. Cross-currency allocation rules are pending Finance approval." } }, { status: 422 });
    }
  }

  const { ip, userAgent } = auditContext(request);
  try {
    const result = await db.$transaction(async (tx) => {
      let amount = new Prisma.Decimal(input.amount);
      let currencyCode = txnCurrency;
      let paymentDate = dateOrNull(input.paymentDate || undefined);
      if (input.paymentConfirmationId) {
        const confirmation = await tx.paymentConfirmation.findUnique({ where: { id: input.paymentConfirmationId }, select: { id: true, amountPaid: true, currencyCode: true, actualPaymentDate: true } });
        if (!confirmation) return { error: jsonError("The linked payment confirmation was not found.", 404) };
        const alreadyLinked = await tx.travelPaymentTransaction.findUnique({ where: { paymentConfirmationId: confirmation.id }, select: { id: true } });
        if (alreadyLinked) return { error: jsonError("That payment confirmation is already linked to a travel transaction.", 409) };
        // The confirmation is authoritative for amount/currency/date.
        amount = new Prisma.Decimal(confirmation.amountPaid);
        currencyCode = confirmation.currencyCode;
        paymentDate = confirmation.actualPaymentDate;
        for (const allocation of allocations) {
          if (allocation.currencyCode.toUpperCase() !== currencyCode.toUpperCase()) {
            return { error: NextResponse.json({ error: "Cross-currency allocation is blocked.", blocker: { code: "cross_currency", message: "Allocations must match the linked confirmation currency." } }, { status: 422 }) };
          }
        }
      }
      const allocatedTotal = allocations.reduce((sum, allocation) => sum.plus(new Prisma.Decimal(allocation.amount)), new Prisma.Decimal(0));
      if (allocatedTotal.greaterThan(amount)) {
        return { error: jsonError("Allocations exceed the transaction amount.", 422) };
      }
      const created = await tx.travelPaymentTransaction.create({
        data: {
          bookingId: id,
          clientRequestId: input.clientRequestId,
          source: input.source,
          externalId: input.externalId?.trim() || null,
          paymentConfirmationId: input.paymentConfirmationId ?? null,
          amount,
          currencyCode,
          paymentDate,
          createdById: access.user.id,
          allocations: allocations.length
            ? { create: allocations.map((allocation) => ({ expenseId: allocation.expenseId, amount: new Prisma.Decimal(allocation.amount), currencyCode: allocation.currencyCode.toUpperCase(), createdById: access.user.id })) }
            : undefined,
        },
        include: txInclude,
      });
      await recordAudit(tx, {
        actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_TRANSACTION_RECORDED",
        entityType: "TRAVEL_PAYMENT_TRANSACTION", entityId: created.id,
        summary: `Recorded travel payment transaction on booking ${id}.`,
        newValue: { bookingId: id, currencyCode, allocationCount: allocations.length, linkedConfirmation: Boolean(input.paymentConfirmationId) },
        ip, userAgent,
      });
      return { created };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if ("error" in result) return result.error;
    return NextResponse.json(serializeTransaction(result.created, canReadAccount), { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await db.travelPaymentTransaction.findFirst({ where: { bookingId: id, clientRequestId: input.clientRequestId }, include: txInclude });
      if (winner) return NextResponse.json(serializeTransaction(winner, canReadAccount), { status: 200 });
      return jsonError("That payment confirmation is already linked to a travel transaction.", 409);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return jsonError("A concurrent change occurred. Refresh and retry.", 409);
    console.error("Travel transaction creation failed.", error);
    return jsonError("The travel transaction could not be recorded. Please try again.", 500);
  }
}
