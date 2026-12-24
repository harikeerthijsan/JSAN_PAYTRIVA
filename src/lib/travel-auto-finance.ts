import "server-only";
import { Prisma, TravelBillingStatus } from "@/generated/prisma/client";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { ensureFrankfurterRate } from "@/lib/exchange-rates";
import { planAutoAllocations } from "@/lib/travel-auto-allocation";
import { convertTravelAmount } from "@/lib/travel-finance";

/** Payment transactions recorded automatically on finalize use this key, so a retry never adds a second one. */
export const AUTO_PAYMENT_KEY = "auto:finalize";

const SOURCE_LABELS: Record<string, string> = { PLEO: "Pleo", THIRD_PARTY: "Third party" };

type Actor = { id: string; fullName: string };

/**
 * Fills in the Finance section when a booking is finalized, so the usual case (one payment, in full)
 * needs no manual work:
 *  1. converts each traveler's cost to USD and EUR at the booking-date rate (fetched automatically);
 *  2. records the supplier payment from the form (total, currency, booking date, payment source);
 *  3. splits that payment between the travelers.
 * Anything already entered by hand is left alone. Failures are logged and never undo the finalize;
 * the finance user can still complete the section manually.
 */
export async function autoRecordBookingFinance(bookingId: string, actor: Actor): Promise<{ converted: number; paymentRecorded: boolean; allocations: number }> {
  const booking = await db.travelBooking.findUnique({
    where: { id: bookingId },
    select: {
      id: true, status: true, amount: true, currencyCode: true, paymentSource: true, bookingDate: true, finalizedAt: true,
      expenses: { orderBy: { createdAt: "asc" }, select: { id: true, currencyCode: true, amountLocal: true, amountUsd: true, fxEffectiveDate: true } },
      _count: { select: { transactions: true } },
    },
  });
  if (!booking || booking.status !== "FINALIZED") return { converted: 0, paymentRecorded: false, allocations: 0 };
  const effectiveDate = booking.bookingDate ?? booking.finalizedAt ?? new Date();

  // 1. Currency conversion for rows never converted. A USD amount typed by hand for another
  // currency is kept; USD rows (whose USD amount is simply the original) also get their EUR value.
  let converted = 0;
  const toConvert = booking.expenses.filter((expense) => expense.amountLocal && expense.currencyCode && expense.fxEffectiveDate === null
    && (expense.amountUsd === null || expense.currencyCode.toUpperCase() === "USD"));
  const currencies = [...new Set(toConvert.map((expense) => expense.currencyCode!.toUpperCase()))];
  await Promise.all([...currencies, "EUR"].map((code) => ensureFrankfurterRate(code, effectiveDate).catch(() => undefined)));
  for (const expense of toConvert) {
    try {
      const fx = await convertTravelAmount(db, expense.currencyCode!, new Prisma.Decimal(expense.amountLocal!), effectiveDate);
      if (!fx.ok) continue;
      const updated = await db.travelExpense.updateMany({
        where: { id: expense.id, fxEffectiveDate: null },
        data: {
          amountUsd: fx.amountUsd, amountEur: fx.amountEur, fxRate: fx.fxRate, fxDirection: "USD_PER_UNIT",
          fxRateSource: fx.source, fxEffectiveDate: fx.effectiveDate, fxProvenance: `${fx.provenance}; converted automatically on finalize`,
        },
      });
      converted += updated.count;
    } catch (error) {
      console.error("Automatic travel FX conversion failed.", expense.id, error instanceof Error ? error.message : error);
    }
  }

  // 2 + 3. The supplier payment and its split, only when no payment has been recorded yet.
  let paymentRecorded = false;
  let allocations = 0;
  if (booking._count.transactions === 0 && booking.amount && booking.amount.greaterThan(0) && booking.currencyCode) {
    const currencyCode = booking.currencyCode.toUpperCase();
    const plan = planAutoAllocations(booking.amount.toString(), currencyCode, booking.expenses.map((expense) => ({
      id: expense.id, currencyCode: expense.currencyCode, amountLocal: expense.amountLocal?.toString() ?? null,
    })));
    try {
      await db.$transaction(async (tx) => {
        const created = await tx.travelPaymentTransaction.create({
          data: {
            bookingId: booking.id,
            clientRequestId: AUTO_PAYMENT_KEY,
            source: SOURCE_LABELS[booking.paymentSource ?? ""] ?? "Booking total",
            amount: booking.amount!,
            currencyCode,
            paymentDate: effectiveDate,
            createdById: actor.id,
            allocations: plan.length
              ? { create: plan.map((entry) => ({ expenseId: entry.expenseId, amount: new Prisma.Decimal(entry.amount), currencyCode, createdById: actor.id })) }
              : undefined,
          },
        });
        await recordAudit(tx, {
          actorId: actor.id, actorName: actor.fullName, action: "TRAVEL_FINANCE_AUTO_RECORDED",
          entityType: "TRAVEL_PAYMENT_TRANSACTION", entityId: created.id,
          summary: `Recorded the supplier payment automatically when travel booking ${booking.id} was finalized.`,
          newValue: { bookingId: booking.id, amount: booking.amount!.toString(), currencyCode, allocationCount: plan.length, convertedRows: converted },
        });
      });
      paymentRecorded = true;
      allocations = plan.length;
    } catch (error) {
      // P2002: a retry already recorded it.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        console.error("Automatic travel payment recording failed.", booking.id, error instanceof Error ? error.message : error);
      }
    }
  }
  return { converted, paymentRecorded, allocations };
}

/** When the client approves an external claim, the booking's traveler costs are marked as billed. */
export async function markBookingBilled(tx: Prisma.TransactionClient, bookingId: string, actorId: string): Promise<number> {
  const result = await tx.travelExpense.updateMany({
    where: { bookingId, billingStatus: TravelBillingStatus.NOT_BILLED },
    data: { billingStatus: TravelBillingStatus.BILLED, billedAt: new Date(), billedById: actorId },
  });
  return result.count;
}
