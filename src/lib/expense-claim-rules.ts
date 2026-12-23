import { z } from "zod";

/** Claim statuses, in the order the Expense Team usually moves through them. */
export const EXPENSE_CLAIM_STATUSES = ["SUBMITTED", "IN_PROGRESS", "ON_HOLD", "REJECTED", "APPROVED"] as const;
export type ExpenseClaimStatusKey = typeof EXPENSE_CLAIM_STATUSES[number];

export const EXPENSE_CLAIM_LABELS: Record<ExpenseClaimStatusKey, string> = {
  SUBMITTED: "Submitted",
  IN_PROGRESS: "In progress",
  ON_HOLD: "On hold",
  REJECTED: "Rejected",
  APPROVED: "Approved",
};

export const TRAVEL_EXPENSE = "travel:expense";

const amountPattern = /^\d{1,14}(\.\d{1,6})?$/;

export const expenseClaimUpdateSchema = z.object({
  expenseNumber: z.string().trim().min(1, "Enter the expense number.").max(60, "Use 60 characters or fewer."),
  status: z.enum(EXPENSE_CLAIM_STATUSES),
  approvedAmount: z.string().trim().optional().or(z.literal("")),
  approvedCurrency: z.string().trim().toUpperCase().optional().or(z.literal("")),
  comment: z.string().trim().max(2000, "Use 2,000 characters or fewer.").optional().or(z.literal("")),
  /** The claim's updatedAt when the form was opened, so two people can't overwrite each other. */
  expectedUpdatedAt: z.string().optional().or(z.literal("")),
});
export type ExpenseClaimUpdateInput = z.infer<typeof expenseClaimUpdateSchema>;

export type CurrentClaim = {
  expenseNumber: string;
  status: ExpenseClaimStatusKey;
  approvedAmount: string | null;
  approvedCurrency: string | null;
} | null;

export type ClaimChange = {
  expenseNumber: string;
  status: ExpenseClaimStatusKey;
  approvedAmount: string | null;
  approvedCurrency: string | null;
  comment: string | null;
};

/**
 * Checks an Expense Team update against the business rules and returns the values to save, or
 * field errors. Rules: a reason is required for On hold and Rejected; Approved needs a positive
 * amount and currency; changing an already approved claim needs a reason; an update must change
 * something or add a comment.
 */
export function evaluateClaimUpdate(current: CurrentClaim, input: ExpenseClaimUpdateInput):
  { ok: true; change: ClaimChange } | { ok: false; error: string; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  const comment = input.comment?.trim() || null;
  let approvedAmount: string | null = null;
  let approvedCurrency: string | null = null;

  if (input.status === "APPROVED") {
    const amount = input.approvedAmount?.trim() ?? "";
    if (!amount) fields.approvedAmount = "Enter the amount the client approved.";
    else if (!amountPattern.test(amount) || Number(amount) <= 0) fields.approvedAmount = "Enter a positive amount with up to 6 decimals.";
    else approvedAmount = normalizeAmount(amount);
    const currency = input.approvedCurrency?.trim().toUpperCase() ?? "";
    if (!/^[A-Z]{3}$/.test(currency)) fields.approvedCurrency = "Choose the currency of the approved amount.";
    else approvedCurrency = currency;
  }
  if ((input.status === "ON_HOLD" || input.status === "REJECTED") && !comment) {
    fields.comment = input.status === "REJECTED" ? "Give the reason the client rejected the claim." : "Say what the claim is waiting for.";
  }

  const change: ClaimChange = { expenseNumber: input.expenseNumber.trim(), status: input.status, approvedAmount, approvedCurrency, comment };
  if (current) {
    const changesApproved = current.status === "APPROVED" && (
      change.status !== "APPROVED"
      || change.approvedAmount !== normalizeAmount(current.approvedAmount ?? "")
      || change.approvedCurrency !== current.approvedCurrency
    );
    if (changesApproved && !comment) fields.comment = "This claim was already approved. Give the reason for the change.";
    const unchanged = change.expenseNumber === current.expenseNumber && change.status === current.status
      && change.approvedAmount === (current.approvedAmount === null ? null : normalizeAmount(current.approvedAmount))
      && change.approvedCurrency === current.approvedCurrency;
    if (unchanged && !comment && !Object.keys(fields).length) {
      return { ok: false, error: "Nothing changed. Update the status or add a comment.", fields: { comment: "Add a comment or change the status." } };
    }
  }
  if (Object.keys(fields).length) return { ok: false, error: "Please correct the highlighted fields.", fields };
  return { ok: true, change };
}

/** "0120.500000" -> "120.5" so amounts compare by value, not by how they were typed. */
export function normalizeAmount(value: string): string {
  if (!value) return "";
  const [whole, fraction = ""] = value.trim().split(".");
  const cleanWhole = whole.replace(/^0+(?=\d)/, "");
  const cleanFraction = fraction.replace(/0+$/, "");
  return cleanFraction ? `${cleanWhole}.${cleanFraction}` : cleanWhole;
}

/** True when a travel booking should appear in the Expense Team's queue. */
export function isClaimable(booking: { status: string; billType: string | null }): boolean {
  return booking.status === "FINALIZED" && booking.billType === "EXTERNAL";
}
