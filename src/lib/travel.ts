import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Prisma, TravelBookingStatus } from "@/generated/prisma/client";
import type { TravelBooking, TravelDocument, TravelExpense } from "@/generated/prisma/client";
import { APPROVAL_DOCUMENT_KINDS, calculateNights, countTravelers, deriveMonth, travelAmountPattern } from "@/lib/travel-rules";

// Travel Management domain logic (Phase 1). This module is deliberately isolated from the
// payment-request workflow: nothing here creates a PaymentRequest, PaymentConfirmation, or any
// external transaction. Access is least-privilege and creator-scoped — cross-user and
// cross-project draft access is a Phase 0 unresolved decision (DR-A3) and is NOT granted here.

export const TRAVEL_READ = "travel:access";
export const TRAVEL_DRAFT = "travel:draft";
// Org-wide read-only visibility: holders read every employee's bookings; writes stay creator-scoped.
export const TRAVEL_READ_ALL = "travel:read_all";

const LOOKUP_LIMIT = 20;
const MAX_EXPENSE_ROWS = 100;

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const optionalDate = z
  .string()
  .trim()
  .max(10)
  .refine((value) => value === "" || isCalendarDate(value), "Enter a valid calendar date.")
  .optional();

const optionalText = (max: number) => z.string().trim().max(max).optional();
const optionalAmount = z
  .string()
  .trim()
  .refine((value) => value === "" || travelAmountPattern.test(value), "Enter a valid amount with up to 6 decimal places.")
  .optional();

// A stable, client-generated row identifier (cuid/uuid-like). Used end to end so autosave can
// add, edit, and remove rows by a stable key without server round-trips creating duplicates.
const rowId = z.string().trim().min(1).max(40);

export const createBookingSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(64),
  bookingType: optionalText(60),
  bookingNumber: optionalText(60),
  supplierName: optionalText(160),
  singleProjectEntry: z.boolean().optional(),
});

export const expenseRowSchema = z.object({
  id: rowId,
  travelerUserId: z.string().trim().min(1).max(40).optional().or(z.literal("")),
  projectId: z.string().trim().min(1).max(40).optional().or(z.literal("")),
  expenseType: optionalText(60),
  currencyCode: z.string().trim().max(3).optional(),
  amountLocal: optionalAmount,
  amountUsd: optionalAmount,
  remarks: optionalText(500),
});

export const updateBookingSchema = z.object({
  expectedVersion: z.number().int().min(1),
  bookingType: optionalText(60),
  bookingNumber: optionalText(60),
  supplierName: optionalText(160),
  supplierReference: optionalText(160),
  pnr: optionalText(60),
  bookingDate: optionalDate,
  country: optionalText(80),
  fromCity: optionalText(120),
  toCity: optionalText(120),
  checkInDate: optionalDate,
  checkOutDate: optionalDate,
  ticketCount: z.number().int().min(1).max(2147483647).nullish(),
  roomCount: z.number().int().min(1).max(2147483647).nullish(),
  singleProjectEntry: z.boolean().optional(),
  amount: optionalAmount,
  currencyCode: z.string().trim().max(3).optional(),
  remarks: optionalText(1000),
  billType: z.enum(["INTERNAL", "EXTERNAL"]).optional().or(z.literal("")),
  approvedByName: optionalText(160),
  paymentSource: z.enum(["PLEO", "THIRD_PARTY"]).optional().or(z.literal("")),
  expenses: z.array(expenseRowSchema).max(MAX_EXPENSE_ROWS).optional(),
});

export const cancelBookingSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(3).max(500),
});

export const finalizeBookingSchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const copyBookingSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(64).optional(),
});

export type UpdateBookingInput = z.infer<typeof updateBookingSchema>;
export type ExpenseRowInput = z.infer<typeof expenseRowSchema>;

export const lookupLimit = LOOKUP_LIMIT;

// Travel booking numbering convention: TRV-YYYYMMDD-<10 hex>. Assigned at draft creation and on
// copy. Not globally unique-constrained (collisions are astronomically unlikely and non-fatal).
export function newBookingNumber(): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `TRV-${date}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

export function dateFromInput(value: string | undefined | null): Date | null {
  if (!value) return null;
  return new Date(`${value}T00:00:00.000Z`);
}

function dateToInput(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function decimalToString(value: Prisma.Decimal | null): string | null {
  return value === null ? null : value.toString();
}

export function bookingFieldData(input: UpdateBookingInput) {
  // Only the booking-level columns; expense rows are applied separately.
  return {
    bookingType: input.bookingType?.trim() || null,
    bookingNumber: input.bookingNumber?.trim() || null,
    supplierName: input.supplierName?.trim() || null,
    supplierReference: input.supplierReference?.trim() || null,
    pnr: input.pnr?.trim() || null,
    bookingDate: dateFromInput(input.bookingDate),
    country: input.country?.trim() || null,
    fromCity: input.fromCity?.trim() || null,
    toCity: input.toCity?.trim() || null,
    checkInDate: dateFromInput(input.checkInDate),
    checkOutDate: dateFromInput(input.checkOutDate),
    ticketCount: input.ticketCount,
    roomCount: input.roomCount,
    singleProjectEntry: input.singleProjectEntry,
    amount: toAmount(input.amount),
    currencyCode: input.currencyCode?.trim().toUpperCase() || null,
    remarks: input.remarks?.trim() || null,
    billType: input.billType || null,
    approvedByName: input.approvedByName?.trim() || null,
    paymentSource: input.paymentSource || null,
  };
}

type BookingWithRelations = TravelBooking & { expenses: TravelExpense[]; documents?: TravelDocument[] };

// Serialize only the fields the client needs, converting Decimals to strings and Dates to
// day-only strings. The current version is always included so the editor can guard stale writes.
// Storage keys and filesystem paths are never included in document metadata.
export function serializeBooking(booking: BookingWithRelations) {
  const bookingDate = dateToInput(booking.bookingDate);
  const checkInDate = dateToInput(booking.checkInDate);
  const checkOutDate = dateToInput(booking.checkOutDate);
  const { nights } = calculateNights(checkInDate, checkOutDate);
  return {
    id: booking.id,
    status: booking.status,
    version: booking.version,
    bookingNumber: booking.bookingNumber,
    bookingType: booking.bookingType,
    supplierName: booking.supplierName,
    supplierReference: booking.supplierReference,
    pnr: booking.pnr,
    bookingDate,
    country: booking.country,
    fromCity: booking.fromCity,
    toCity: booking.toCity,
    checkInDate,
    checkOutDate,
    ticketCount: booking.ticketCount,
    roomCount: booking.roomCount,
    singleProjectEntry: booking.singleProjectEntry,
    amount: decimalToString(booking.amount),
    currencyCode: booking.currencyCode,
    remarks: booking.remarks,
    billType: booking.billType,
    approvedByName: booking.approvedByName,
    paymentSource: booking.paymentSource,
    month: deriveMonth(bookingDate),
    nights,
    finalizedAt: booking.finalizedAt?.toISOString() ?? null,
    canceledAt: booking.canceledAt?.toISOString() ?? null,
    cancelReason: booking.cancelReason,
    createdAt: booking.createdAt.toISOString(),
    updatedAt: booking.updatedAt.toISOString(),
    expenses: booking.expenses.map(serializeExpense),
    documents: (booking.documents ?? []).map(serializeDocument),
  };
}

export function serializeDocument(document: TravelDocument) {
  // Deliberately excludes storageKey and any filesystem path.
  return {
    id: document.id,
    bookingId: document.bookingId,
    expenseId: document.expenseId,
    kind: document.kind,
    filename: document.filename,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    createdAt: document.createdAt.toISOString(),
  };
}

export function serializeExpense(expense: TravelExpense) {
  return {
    id: expense.id,
    travelerUserId: expense.travelerUserId,
    projectId: expense.projectId,
    travelerName: expense.travelerName,
    travelerEmployeeRef: expense.travelerEmployeeRef,
    projectCode: expense.projectCode,
    projectName: expense.projectName,
    expenseType: expense.expenseType,
    currencyCode: expense.currencyCode,
    amountLocal: decimalToString(expense.amountLocal),
    amountUsd: decimalToString(expense.amountUsd),
    remarks: expense.remarks,
  };
}

export function serializeListItem(booking: TravelBooking & { _count: { expenses: number }; expenses: Array<Pick<TravelExpense, "travelerUserId">> }) {
  return {
    id: booking.id,
    status: booking.status,
    version: booking.version,
    bookingType: booking.bookingType,
    bookingNumber: booking.bookingNumber,
    supplierName: booking.supplierName,
    bookingDate: dateToInput(booking.bookingDate),
    expenseCount: booking._count.expenses,
    travelerCount: countTravelers(booking.expenses),
    createdAt: booking.createdAt.toISOString(),
    updatedAt: booking.updatedAt.toISOString(),
  };
}

export function toAmount(value: string | undefined): Prisma.Decimal | null {
  if (!value || value.trim() === "") return null;
  return new Prisma.Decimal(value);
}

export const DRAFT_STATUS = TravelBookingStatus.DRAFT;
export const FINALIZED_STATUS = TravelBookingStatus.FINALIZED;
export const CANCELLED_STATUS = TravelBookingStatus.CANCELLED;

// Adapters from persisted records to the pure-rule shapes used by travel-rules.
export function toRuleBooking(booking: TravelBooking & { documents?: Array<Pick<TravelDocument, "kind">> }) {
  return {
    bookingType: booking.bookingType,
    supplierName: booking.supplierName,
    supplierReference: booking.supplierReference,
    bookingDate: dateToInput(booking.bookingDate),
    checkInDate: dateToInput(booking.checkInDate),
    checkOutDate: dateToInput(booking.checkOutDate),
    amount: decimalToString(booking.amount),
    currencyCode: booking.currencyCode,
    singleProjectEntry: booking.singleProjectEntry,
    billType: booking.billType,
    approvedByName: booking.approvedByName,
    hasApprovalDocument: (booking.documents ?? []).some((document) => APPROVAL_DOCUMENT_KINDS.includes(document.kind)),
    paymentSource: booking.paymentSource,
  };
}

export function toRuleExpenses(expenses: TravelExpense[]) {
  return expenses.map((expense) => ({
    projectId: expense.projectId,
    expenseType: expense.expenseType,
    currencyCode: expense.currencyCode,
    amountLocal: decimalToString(expense.amountLocal),
  }));
}

// Find possible duplicate records within the caller's own scope only (creator-scoped), so no
// inaccessible booking or traveler detail can be revealed. Supplier candidates match on provider,
// reference, service type, and a relevant date; expense candidates on traveler, project, amount,
// and currency. These are advisory — no hard-unique key is approved for travel records.
export async function findDuplicateCandidates(
  client: Prisma.TransactionClient,
  userId: string,
  booking: TravelBooking & { expenses: TravelExpense[] },
) {
  const supplierOr: Prisma.TravelBookingWhereInput[] = [];
  if (booking.supplierReference) supplierOr.push({ supplierReference: booking.supplierReference });
  if (booking.bookingDate) supplierOr.push({ bookingDate: booking.bookingDate });
  const supplierCandidates = booking.supplierName && supplierOr.length
    ? await client.travelBooking.findMany({
        where: {
          createdById: userId,
          id: { not: booking.id },
          status: { not: CANCELLED_STATUS },
          supplierName: booking.supplierName,
          bookingType: booking.bookingType,
          OR: supplierOr,
        },
        select: { id: true, bookingNumber: true, supplierName: true, supplierReference: true, bookingType: true, bookingDate: true, status: true },
        take: 20,
      })
    : [];

  const expenseCandidates: Array<{ bookingId: string; bookingNumber: string | null; expenseId: string; expenseType: string | null }> = [];
  for (const expense of booking.expenses) {
    if (!expense.amountLocal || !expense.currencyCode || (!expense.travelerUserId && !expense.projectId)) continue;
    const matches = await client.travelExpense.findMany({
      where: {
        bookingId: { not: booking.id },
        amountLocal: expense.amountLocal,
        currencyCode: expense.currencyCode,
        ...(expense.travelerUserId ? { travelerUserId: expense.travelerUserId } : {}),
        ...(expense.projectId ? { projectId: expense.projectId } : {}),
        // Scope to the caller's own bookings only.
        booking: { createdById: userId, status: { not: CANCELLED_STATUS } },
      },
      select: { id: true, expenseType: true, booking: { select: { id: true, bookingNumber: true } } },
      take: 20,
    });
    for (const match of matches) {
      expenseCandidates.push({ bookingId: match.booking.id, bookingNumber: match.booking.bookingNumber, expenseId: match.id, expenseType: match.expenseType });
    }
  }

  return {
    supplierCandidates: supplierCandidates.map((candidate) => ({
      id: candidate.id,
      bookingNumber: candidate.bookingNumber,
      supplierName: candidate.supplierName,
      supplierReference: candidate.supplierReference,
      bookingType: candidate.bookingType,
      bookingDate: dateToInput(candidate.bookingDate),
      status: candidate.status,
    })),
    expenseCandidates,
    count: supplierCandidates.length + expenseCandidates.length,
  };
}
