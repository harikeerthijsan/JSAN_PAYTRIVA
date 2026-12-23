import "server-only";
import type { ExpenseClaim, ExpenseClaimEvent, Prisma } from "@/generated/prisma/client";
import { TRAVEL_EXPENSE } from "@/lib/expense-claim-rules";

export const TRAVEL_READ_ALL = "travel:read_all";

/** The Expense Team (travel:expense) and org-wide travel readers can see the claims queue. */
export function canViewClaims(permissions: readonly string[]): boolean {
  return permissions.includes(TRAVEL_EXPENSE) || permissions.includes(TRAVEL_READ_ALL) || permissions.includes("platform:admin");
}

export function canManageClaims(permissions: readonly string[]): boolean {
  return permissions.includes(TRAVEL_EXPENSE);
}

/** Bookings in the queue: finalized external bills, plus cancelled ones that already have a claim. */
export const claimQueueWhere: Prisma.TravelBookingWhereInput = {
  billType: "EXTERNAL",
  OR: [{ status: "FINALIZED" }, { status: "CANCELLED", expenseClaim: { isNot: null } }],
};

export const claimListSelect = {
  id: true,
  bookingNumber: true,
  supplierName: true,
  bookingType: true,
  bookingDate: true,
  fromCity: true,
  toCity: true,
  amount: true,
  currencyCode: true,
  status: true,
  finalizedAt: true,
  approvedByName: true,
  createdBy: { select: { fullName: true } },
  expenseClaim: { include: { updatedBy: { select: { fullName: true } } } },
} satisfies Prisma.TravelBookingSelect;

type ClaimListRow = Prisma.TravelBookingGetPayload<{ select: typeof claimListSelect }>;

const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const amount = (value: Prisma.Decimal | null) => (value === null ? null : value.toString());

export function serializeClaim(claim: (ExpenseClaim & { updatedBy?: { fullName: string } | null }) | null) {
  if (!claim) return null;
  return {
    id: claim.id,
    expenseNumber: claim.expenseNumber,
    status: claim.status,
    approvedAmount: amount(claim.approvedAmount),
    approvedCurrency: claim.approvedCurrency,
    comment: claim.comment,
    updatedByName: claim.updatedBy?.fullName ?? null,
    createdAt: claim.createdAt.toISOString(),
    updatedAt: claim.updatedAt.toISOString(),
  };
}

export function serializeClaimEvent(event: ExpenseClaimEvent) {
  return {
    id: event.id,
    actorName: event.actorName,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    expenseNumber: event.expenseNumber,
    approvedAmount: amount(event.approvedAmount),
    approvedCurrency: event.approvedCurrency,
    comment: event.comment,
    createdAt: event.createdAt.toISOString(),
  };
}

export function serializeClaimRow(row: ClaimListRow) {
  return {
    bookingId: row.id,
    bookingNumber: row.bookingNumber,
    supplierName: row.supplierName,
    bookingType: row.bookingType,
    bookingDate: day(row.bookingDate),
    route: [row.fromCity, row.toCity].filter(Boolean).join(" → ") || null,
    bookedAmount: amount(row.amount),
    bookedCurrency: row.currencyCode,
    bookingStatus: row.status,
    finalizedAt: row.finalizedAt?.toISOString() ?? null,
    createdByName: row.createdBy.fullName,
    clientApprover: row.approvedByName,
    claim: serializeClaim(row.expenseClaim),
  };
}
