import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type {
  TravelPaymentTransaction, TravelPaymentAllocation, TravelRefund, TravelRefundReceipt,
  TravelCreditShell, TravelCreditShellUsage, TravelExpense, PaymentConfirmation,
} from "@/generated/prisma/client";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/supported-currencies";

export const TRAVEL_FINANCE = "travel:finance";
export const READ_PAYMENT_ACCOUNT = "payments:read_payment_account";

const amountPattern = /^\d{1,14}(?:\.\d{1,6})?$/;
const amount = z.string().trim().regex(amountPattern, "Enter a valid amount with up to 6 decimal places.");
const optionalDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid calendar date.").optional().or(z.literal(""));
const currency = z.string().trim().min(1).max(3);

export const allocationInputSchema = z.object({ expenseId: z.string().trim().min(1).max(40), amount, currencyCode: currency });
export const transactionSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(64),
  source: z.string().trim().min(1).max(80),
  externalId: z.string().trim().max(120).optional(),
  paymentConfirmationId: z.string().trim().min(1).max(40).optional(),
  amount,
  currencyCode: currency,
  paymentDate: optionalDate,
  allocations: z.array(allocationInputSchema).max(100).optional(),
});
export const addAllocationSchema = allocationInputSchema;
export const fxSchema = z.object({ expectedVersion: z.number().int().min(1).optional(), effectiveDate: optionalDate });
export const billingSchema = z.object({ status: z.enum(["NOT_BILLED", "BILLED"]) });
export const refundSchema = z.object({ expectedAmount: amount.optional(), currencyCode: currency });
export const refundReceiptSchema = z.object({ amount, currencyCode: currency, receivedDate: optionalDate, reference: z.string().trim().max(120).optional() });
export const creditShellSchema = z.object({ amount, currencyCode: currency, supplierReference: z.string().trim().max(160).optional(), expiryDate: optionalDate });
export const creditShellUsageSchema = z.object({ amount, currencyCode: currency, usedDate: optionalDate, reference: z.string().trim().max(120).optional() });
export function isSupportedTravelCurrency(code: string): boolean {
  return (SUPPORTED_CURRENCY_CODES as readonly string[]).includes(code.trim().toUpperCase());
}

export function dateOrNull(value: string | undefined): Date | null {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

type FxClient = Prisma.TransactionClient;
export type FxResult =
  | { ok: true; amountUsd: Prisma.Decimal; amountEur: Prisma.Decimal | null; fxRate: Prisma.Decimal; source: string; provenance: string; effectiveDate: Date }
  | { ok: false; code: string; message: string };

// Convert a local amount to USD (and EUR when a EUR rate exists) using PAYTRIVA's configured
// historical rates. Only the approved Travel currency set (EUR/GBP/USD) is converted; anything
// else, or a missing rate, returns an explicit unavailable state rather than guessing.
export async function convertTravelAmount(client: FxClient, currencyCode: string, localAmount: Prisma.Decimal, effectiveDate: Date): Promise<FxResult> {
  const code = currencyCode.trim().toUpperCase();
  if (!isSupportedTravelCurrency(code)) {
    return { ok: false, code: "currency", message: `${code} is not in the approved Travel currency set (EUR/GBP/USD). Converting it is blocked pending Finance decision DR-F2.` };
  }
  const usdRate = code === "USD"
    ? { usdPerUnit: new Prisma.Decimal(1), source: "USD base currency" }
    : await client.currencyExchangeRate.findFirst({ where: { currencyCode: code, effectiveAt: { lte: effectiveDate } }, orderBy: { effectiveAt: "desc" } });
  if (!usdRate) return { ok: false, code: "rate", message: `No configured ${code} exchange rate is effective on or before ${effectiveDate.toISOString().slice(0, 10)}.` };
  const amountUsd = localAmount.mul(usdRate.usdPerUnit);
  let amountEur: Prisma.Decimal | null = null;
  if (code === "EUR") amountEur = localAmount;
  else {
    const eurRate = await client.currencyExchangeRate.findFirst({ where: { currencyCode: "EUR", effectiveAt: { lte: effectiveDate } }, orderBy: { effectiveAt: "desc" } });
    if (eurRate) amountEur = amountUsd.div(eurRate.usdPerUnit).toDecimalPlaces(6);
  }
  return {
    ok: true,
    amountUsd: amountUsd.toDecimalPlaces(6),
    amountEur,
    fxRate: new Prisma.Decimal(usdRate.usdPerUnit),
    source: usdRate.source,
    provenance: "PAYTRIVA configured exchange rate",
    effectiveDate,
  };
}

// ---- Serialization (scoped) ----

function dec(value: Prisma.Decimal | null): string | null {
  return value === null ? null : value.toString();
}
function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function serializeAllocation(allocation: TravelPaymentAllocation) {
  return { id: allocation.id, expenseId: allocation.expenseId, amount: allocation.amount.toString(), currencyCode: allocation.currencyCode, createdAt: allocation.createdAt.toISOString() };
}

type TransactionWithRelations = TravelPaymentTransaction & { allocations: TravelPaymentAllocation[]; paymentConfirmation?: PaymentConfirmation | null };

// Serialize a transaction. When linked to a PAYTRIVA confirmation, the confirmation is the
// authoritative source for amount/currency/date; a later AP correction that changes it surfaces a
// reconciliation discrepancy here. The payment account is only included for viewers with the
// existing payments:read_payment_account permission; proof is never inlined.
export function serializeTransaction(transaction: TransactionWithRelations, canReadAccount: boolean) {
  const allocated = transaction.allocations.reduce((sum, allocation) => sum.plus(allocation.amount), new Prisma.Decimal(0));
  const confirmation = transaction.paymentConfirmation ?? null;
  const authoritative = confirmation
    ? { amount: confirmation.amountPaid.toString(), currencyCode: confirmation.currencyCode, paymentDate: confirmation.actualPaymentDate.toISOString().slice(0, 10), proofHref: `/api/payment-documents/${confirmation.proofDocumentId}`, paymentReference: confirmation.paymentReference }
    : null;
  let discrepancy: { code: string; message: string } | null = null;
  if (confirmation) {
    if (!confirmation.amountPaid.equals(transaction.amount) || confirmation.currencyCode !== transaction.currencyCode) {
      discrepancy = { code: "amount_mismatch", message: "The linked payment confirmation was corrected and no longer matches this transaction's recorded amount/currency. Review the allocation." };
    } else if (allocated.greaterThan(confirmation.amountPaid)) {
      discrepancy = { code: "overallocated", message: "Allocations exceed the confirmed payment amount." };
    }
  }
  return {
    id: transaction.id,
    source: transaction.source,
    externalId: transaction.externalId,
    amount: transaction.amount.toString(),
    currencyCode: transaction.currencyCode,
    paymentDate: iso(transaction.paymentDate),
    allocatedTotal: allocated.toString(),
    available: transaction.amount.minus(allocated).toString(),
    allocations: transaction.allocations.map(serializeAllocation),
    linkedConfirmation: authoritative
      ? { ...authoritative, paymentAccount: canReadAccount && confirmation ? confirmation.paymentAccount : null }
      : null,
    reconciliationDiscrepancy: discrepancy,
    createdAt: transaction.createdAt.toISOString(),
  };
}

export function refundReceivedTotal(receipts: TravelRefundReceipt[]): Prisma.Decimal {
  return receipts.reduce((sum, receipt) => sum.plus(receipt.amount), new Prisma.Decimal(0));
}

export function serializeRefund(refund: TravelRefund & { receipts: TravelRefundReceipt[] }) {
  const received = refundReceivedTotal(refund.receipts);
  return {
    id: refund.id, expenseId: refund.expenseId, status: refund.status, currencyCode: refund.currencyCode,
    expectedAmount: dec(refund.expectedAmount), receivedTotal: received.toString(),
    receipts: refund.receipts.map((receipt) => ({ id: receipt.id, amount: receipt.amount.toString(), currencyCode: receipt.currencyCode, receivedDate: receipt.receivedDate?.toISOString().slice(0, 10) ?? null, reference: receipt.reference, createdAt: receipt.createdAt.toISOString() })),
    createdAt: refund.createdAt.toISOString(),
  };
}

export function creditShellUsedTotal(usages: TravelCreditShellUsage[]): Prisma.Decimal {
  return usages.reduce((sum, usage) => sum.plus(usage.amount), new Prisma.Decimal(0));
}

export function serializeCreditShell(shell: TravelCreditShell & { usages: TravelCreditShellUsage[] }) {
  const used = creditShellUsedTotal(shell.usages);
  return {
    id: shell.id, expenseId: shell.expenseId, status: shell.status, supplierReference: shell.supplierReference,
    amount: shell.amount.toString(), currencyCode: shell.currencyCode, expiryDate: shell.expiryDate?.toISOString().slice(0, 10) ?? null,
    usedTotal: used.toString(), remaining: shell.amount.minus(used).toString(),
    usages: shell.usages.map((usage) => ({ id: usage.id, amount: usage.amount.toString(), currencyCode: shell.currencyCode, usedDate: usage.usedDate?.toISOString().slice(0, 10) ?? null, reference: usage.reference, createdAt: usage.createdAt.toISOString() })),
    createdAt: shell.createdAt.toISOString(),
  };
}

export function serializeExpenseFinance(expense: TravelExpense) {
  return {
    id: expense.id,
    amountEur: dec(expense.amountEur),
    amountUsd: dec(expense.amountUsd),
    fxRate: dec(expense.fxRate),
    fxDirection: expense.fxDirection,
    fxRateSource: expense.fxRateSource,
    fxEffectiveDate: expense.fxEffectiveDate?.toISOString().slice(0, 10) ?? null,
    fxProvenance: expense.fxProvenance,
    billingStatus: expense.billingStatus,
    billedAt: iso(expense.billedAt),
  };
}

// The caps feature stays blocked until Finance approves its basis, duration, passenger count,
// grain, and rounding (DR-F5). Surfaced so the UI/API can explain why no cap is computed, and to
// record the group-dedup requirement for when a rule is approved.
export function capRuleDependencies() {
  return [{ rule: "DR-F5", message: "Cap limits are not calculated: the expense basis, eligible duration, passenger count, calculation grain, and rounding are pending Finance approval. A group reservation must not receive the allowance multiple times once a rule is approved." }];
}
