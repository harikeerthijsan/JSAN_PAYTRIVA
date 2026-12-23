// Pure Travel Management rules: calendar derivations and the finalization policy. No database or
// server-only imports so this can be unit tested directly. The policy applies only Phase 0
// APPROVED baseline rules as blockers; unresolved decisions are surfaced as explained
// ruleDependencies rather than silently enforced, keeping drafts usable.

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const SUPPORTED_CURRENCIES = new Set(["EUR", "GBP", "USD"]);
const STAY_TYPES = new Set(["hotel", "hotels", "stay", "accommodation"]);

export type RuleFinding = { code: string; message: string };
export type RuleDependency = { rule: string; message: string };

export type RuleBooking = {
  bookingType: string | null;
  supplierName: string | null;
  supplierReference: string | null;
  bookingDate: string | null; // yyyy-mm-dd
  checkInDate: string | null;
  checkOutDate: string | null;
  amount: string | null;
  currencyCode: string | null;
  singleProjectEntry?: boolean;
  billType?: string | null; // INTERNAL | EXTERNAL
  approvedByName?: string | null;
  hasApprovalDocument?: boolean;
  paymentSource?: string | null; // PLEO | THIRD_PARTY
};

export const TRAVEL_PAYMENT_SOURCES = [
  { value: "PLEO", label: "Pleo" },
  { value: "THIRD_PARTY", label: "Third party" },
] as const;

export const TRAVEL_BILL_TYPES = [
  { value: "INTERNAL", label: "Internal bill" },
  { value: "EXTERNAL", label: "External bill" },
] as const;

// Approval evidence: an internal bill's approval is stored as INTERNAL_APPROVAL, an external
// (client) bill's as CLIENT_APPROVAL. Either satisfies the approval-document requirement.
export const APPROVAL_DOCUMENT_KINDS: readonly string[] = ["INTERNAL_APPROVAL", "CLIENT_APPROVAL"];

export function approvalDocumentKind(billType: string | null | undefined): "INTERNAL_APPROVAL" | "CLIENT_APPROVAL" {
  return billType === "EXTERNAL" ? "CLIENT_APPROVAL" : "INTERNAL_APPROVAL";
}

export type RuleExpense = {
  projectId?: string | null;
  expenseType: string | null;
  currencyCode: string | null;
  amountLocal: string | null;
};

// Derive the three-letter uppercase month from a yyyy-mm-dd Booking Date. Phase 0 flagged the
// stored Month column as unreliable (mismatches with Booking Date), so Month is always derived.
export function deriveMonth(bookingDate: string | null): string | null {
  if (!bookingDate || !/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) return null;
  const monthIndex = Number(bookingDate.slice(5, 7)) - 1;
  return monthIndex >= 0 && monthIndex < 12 ? MONTHS[monthIndex] : null;
}

// Hotel nights = calendar-day difference between check-out and check-in. Returns reversed=true
// when check-out precedes check-in (always a blocker) and nights=null when a date is missing.
export function calculateNights(checkIn: string | null, checkOut: string | null): { nights: number | null; reversed: boolean } {
  if (!checkIn || !checkOut || !/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) {
    return { nights: null, reversed: false };
  }
  const start = Date.UTC(Number(checkIn.slice(0, 4)), Number(checkIn.slice(5, 7)) - 1, Number(checkIn.slice(8, 10)));
  const end = Date.UTC(Number(checkOut.slice(0, 4)), Number(checkOut.slice(5, 7)) - 1, Number(checkOut.slice(8, 10)));
  const nights = Math.round((end - start) / 86_400_000);
  return { nights, reversed: nights < 0 };
}

export function isStayType(bookingType: string | null): boolean {
  return bookingType ? STAY_TYPES.has(bookingType.trim().toLowerCase()) : false;
}

export function isTicketType(bookingType: string | null): boolean {
  return /^(flights?|trains?|rail)$/i.test(bookingType?.trim() ?? "");
}

export function countTravelers(expenses: ReadonlyArray<{ travelerUserId: string | null }>): number {
  return new Set(expenses.map((expense) => expense.travelerUserId).filter(Boolean)).size;
}

export const travelAmountPattern = /^\d{1,14}(?:\.\d{1,6})?$/;

export function travelAmountUnits(value: string): bigint | null {
  const amount = value.trim();
  if (!travelAmountPattern.test(amount)) return null;
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

export function formatTravelAmountUnits(units: bigint): string {
  const sign = units < BigInt(0) ? "-" : "";
  const absolute = units < BigInt(0) ? -units : units;
  const digits = String(absolute).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return sign + digits.slice(0, -6) + (fraction ? "." + fraction : "");
}

export function splitTravelAmount(value: string, count: number, currency: string): string[] {
  const total = travelAmountUnits(value);
  if (total === null || count === 0) return Array<string>(count).fill("");
  const currencyDigits = /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2
    : 2;
  const step = BigInt(10) ** BigInt(6 - currencyDigits);
  const shares = total / step / BigInt(count);
  const remainder = total / step % BigInt(count);
  return Array.from({ length: count }, (_, index) => formatTravelAmountUnits(
    (shares + (BigInt(index) < remainder ? BigInt(1) : BigInt(0))) * step + (index === 0 ? total % step : BigInt(0)),
  ));
}

export function hasText(value: string | null | undefined): boolean {
  return Boolean(value && value.trim());
}

// The unresolved Phase 0 decisions that bear on finalization. Always returned so the UI and API
// can explain why certain checks are informational rather than enforced.
export function finalizationRuleDependencies(): RuleDependency[] {
  return [
    { rule: "DR-A1", message: "Document requirements by expense type and lifecycle stage are pending Business Owner/Admin approval; apart from the required approval PDF, evidence uploads are optional." },
    { rule: "DR-F5", message: "Per-person-per-day cap limits and eligible duration are pending Finance approval and are not evaluated here." },
    { rule: "DR-F3/F4", message: "Billed, refunded, credit-shell, and settled accounting rules are pending Finance approval and are not applied." },
    { rule: "DR-F2", message: "Supported currencies for new bookings are pending Finance confirmation; non EUR/GBP/USD values are allowed but flagged." },
  ];
}

export type FinalizeEvaluation = {
  month: string | null;
  nights: number | null;
  blockers: RuleFinding[];
  warnings: RuleFinding[];
  ruleDependencies: RuleDependency[];
};

// Evaluate whether a booking meets the approved baseline finalization requirements.
// `duplicateCount` is computed by the caller (DB-bound) and surfaced as a warning only, since no
// hard-unique key is approved for travel records.
export function evaluateFinalization(booking: RuleBooking, expenses: RuleExpense[], duplicateCount = 0): FinalizeEvaluation {
  const blockers: RuleFinding[] = [];
  const warnings: RuleFinding[] = [];
  const { nights, reversed } = calculateNights(booking.checkInDate, booking.checkOutDate);

  if (!hasText(booking.bookingType)) blockers.push({ code: "bookingType", message: "Booking type is required to finalize." });
  if (!hasText(booking.supplierName)) blockers.push({ code: "supplierName", message: "Supplier name is required to finalize." });
  if (!hasText(booking.bookingDate)) blockers.push({ code: "bookingDate", message: "Booking date is required to finalize." });
  if (reversed) blockers.push({ code: "dates", message: "Check-out date cannot be before check-in date." });
  if (booking.billType !== "INTERNAL" && booking.billType !== "EXTERNAL") {
    blockers.push({ code: "billType", message: "Select whether this is an internal or external bill." });
  }
  if (!hasText(booking.approvedByName)) blockers.push({ code: "approvedByName", message: "Enter the name of the person who approved this booking." });
  if (!booking.hasApprovalDocument) blockers.push({ code: "approvalDocument", message: "Upload the approval PDF." });
  if (booking.paymentSource !== "PLEO" && booking.paymentSource !== "THIRD_PARTY") {
    blockers.push({ code: "paymentSource", message: "Select the payment source (Pleo or third party)." });
  }
  if (booking.singleProjectEntry) {
    const projectId = expenses[0]?.projectId;
    if (!projectId || expenses.some((expense) => expense.projectId !== projectId)) {
      blockers.push({ code: "project", message: "Select one project for this booking." });
    }
    const total = travelAmountUnits(booking.amount ?? "");
    const currency = booking.currencyCode?.trim().toUpperCase();
    if (!currency) blockers.push({ code: "currency", message: "Select the booking currency." });
    if (total === null) {
      blockers.push({ code: "amount", message: "Enter a valid supplier booking total." });
    } else if (expenses.length && currency) {
      const allocations = expenses.map((expense) => travelAmountUnits(expense.amountLocal ?? ""));
      if (expenses.some((expense) => expense.currencyCode?.trim().toUpperCase() !== currency)
        || allocations.some((amount) => amount === null)
        || allocations.reduce<bigint>((sum, amount) => sum + (amount ?? BigInt(0)), BigInt(0)) !== total) {
        blockers.push({ code: "allocation", message: "Expense allocations must add up to the booking total in its currency." });
      }
    }
  }

  if (expenses.length === 0) {
    blockers.push({ code: "expenses", message: "Add at least one traveler expense before finalizing." });
  } else {
    expenses.forEach((expense, index) => {
      if (!hasText(expense.expenseType)) blockers.push({ code: `expense.${index}.expenseType`, message: `Traveler ${index + 1}: expense type is required.` });
      if (!hasText(expense.amountLocal) || !hasText(expense.currencyCode)) {
        blockers.push({ code: `expense.${index}.amount`, message: `Traveler ${index + 1}: amount and currency are required.` });
      }
      if (hasText(expense.currencyCode) && !SUPPORTED_CURRENCIES.has(expense.currencyCode!.trim().toUpperCase())) {
        warnings.push({ code: `expense.${index}.currency`, message: `Traveler ${index + 1}: ${expense.currencyCode} is outside the currently supported EUR/GBP/USD set (pending DR-F2).` });
      }
    });
  }

  if (isStayType(booking.bookingType) && nights === 0) {
    warnings.push({ code: "sameDay", message: "Check-in and check-out are the same day (same-day stay)." });
  }
  if (hasText(booking.currencyCode) && !SUPPORTED_CURRENCIES.has(booking.currencyCode!.trim().toUpperCase())) {
    warnings.push({ code: "currency", message: `${booking.currencyCode} is outside the currently supported EUR/GBP/USD set (pending DR-F2).` });
  }
  if (duplicateCount > 0) {
    warnings.push({ code: "duplicates", message: `${duplicateCount} possible duplicate record(s) found. Review before finalizing; duplicates do not block finalization.` });
  }

  return {
    month: deriveMonth(booking.bookingDate),
    nights,
    blockers,
    warnings,
    ruleDependencies: finalizationRuleDependencies(),
  };
}
