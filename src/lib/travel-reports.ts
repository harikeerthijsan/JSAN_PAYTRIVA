import "server-only";
import { Prisma, TravelBookingStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import type { ReportColumn, ReportTable } from "@/lib/report-export";
import { countTravelers } from "@/lib/travel-rules";
import {
  type ReportExpenseRow, coverageOf, monthlyExpenses, dailyExpenses, projectExpenses,
  expenseTypeExpenses, employeeExpenses, billingStatusByProject,
} from "@/lib/travel-reconciliation";

export const TRAVEL_READ = "travel:access";
export const TRAVEL_READ_ALL = "travel:read_all";
export const TRAVEL_FINANCE = "travel:finance";

// Resolve the creator-scope for a read: undefined means org-wide (travel:read_all holders see every
// employee's bookings); otherwise reads are restricted to the caller's own bookings (least privilege).
export function readCreatorScope(permissions: string[], userId: string | undefined): string | undefined {
  return permissions.includes(TRAVEL_READ_ALL) ? undefined : userId;
}
export const TRAVEL_REPORT_TYPES = ["monthly", "daily", "project", "expense-type", "employee", "billing", "payments", "refunds"] as const;
export type TravelReportType = typeof TRAVEL_REPORT_TYPES[number];
// Reports that expose Phase 3 restricted financial detail additionally require travel:finance.
export const FINANCE_REPORT_TYPES = new Set<TravelReportType>(["billing", "payments", "refunds"]);
export const EXPORT_ROW_LIMIT = 5000;

export type TravelReportFilters = {
  from: Date | null;
  to: Date | null;
  projectId: string | null;
  employeeId: string | null;
  expenseType: string | null;
  bookingStatus: TravelBookingStatus | null;
  billingStatus: "NOT_BILLED" | "BILLED" | null;
  currency: string | null;
};

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseTravelFilters(url: URL): { filters: TravelReportFilters } | { error: string } {
  const get = (key: string) => url.searchParams.get(key)?.trim() || null;
  const fromRaw = get("from");
  const toRaw = get("to");
  if (fromRaw && !validDay(fromRaw)) return { error: "The from date must be a valid calendar date." };
  if (toRaw && !validDay(toRaw)) return { error: "The to date must be a valid calendar date." };
  const statusRaw = get("status");
  const bookingStatus = statusRaw && (Object.values(TravelBookingStatus) as string[]).includes(statusRaw) ? (statusRaw as TravelBookingStatus) : null;
  if (statusRaw && !bookingStatus) return { error: "Select a valid booking status." };
  const billingRaw = get("billing");
  const billingStatus = billingRaw === "BILLED" || billingRaw === "NOT_BILLED" ? billingRaw : null;
  if (billingRaw && !billingStatus) return { error: "Select a valid billing status." };
  return {
    filters: {
      from: fromRaw ? new Date(`${fromRaw}T00:00:00.000Z`) : null,
      to: toRaw ? new Date(`${toRaw}T23:59:59.999Z`) : null,
      projectId: get("projectId"),
      employeeId: get("employeeId"),
      expenseType: get("expenseType"),
      bookingStatus,
      billingStatus,
      currency: get("currency")?.toUpperCase() ?? null,
    },
  };
}

export function filterSummary(filters: TravelReportFilters, dateBasis: string, currency: string): string[] {
  const parts = [`Date basis: ${dateBasis}`, `Currency: ${currency}`];
  if (filters.from || filters.to) parts.push(`Date range: ${filters.from?.toISOString().slice(0, 10) ?? "…"} to ${filters.to?.toISOString().slice(0, 10) ?? "…"}`);
  if (filters.bookingStatus) parts.push(`Booking status: ${filters.bookingStatus}`);
  if (filters.billingStatus) parts.push(`Billing status: ${filters.billingStatus}`);
  if (filters.projectId) parts.push(`Project: ${filters.projectId}`);
  if (filters.employeeId) parts.push(`Employee: ${filters.employeeId}`);
  if (filters.expenseType) parts.push(`Expense type: ${filters.expenseType}`);
  if (filters.currency) parts.push(`Currency filter: ${filters.currency}`);
  return parts;
}

function dayOf(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

function bookingWhere(userId: string | undefined, filters: TravelReportFilters): Prisma.TravelBookingWhereInput {
  return {
    ...(userId ? { createdById: userId } : {}),
    ...(filters.bookingStatus ? { status: filters.bookingStatus } : {}),
    ...(filters.from || filters.to ? { bookingDate: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) } } : {}),
  };
}

// Fetch the caller's own (creator-scoped) traveler expenses as normalized report rows. Amounts use
// the stored converted snapshot; nothing is recomputed from current rates.
export async function fetchExpenseRows(userId: string | undefined, filters: TravelReportFilters): Promise<ReportExpenseRow[]> {
  const items = await db.travelExpense.findMany({
    where: {
      booking: bookingWhere(userId, filters),
      ...(filters.projectId ? { projectId: filters.projectId } : {}),
      ...(filters.employeeId ? { travelerUserId: filters.employeeId } : {}),
      ...(filters.expenseType ? { expenseType: { equals: filters.expenseType, mode: "insensitive" } } : {}),
      ...(filters.billingStatus ? { billingStatus: filters.billingStatus } : {}),
      ...(filters.currency ? { currencyCode: filters.currency } : {}),
    },
    include: { booking: { select: { id: true, status: true, bookingType: true, bookingDate: true } }, project: { select: { name: true } } },
    take: EXPORT_ROW_LIMIT,
    orderBy: { createdAt: "asc" },
  });
  return items.map((item) => ({
    bookingId: item.bookingId,
    bookingStatus: item.booking.status,
    bookingType: item.booking.bookingType,
    bookingDate: dayOf(item.booking.bookingDate),
    monthLabel: null, // live data derives Month from Booking Date; legacy label is workbook-only
    projectId: item.projectId,
    projectName: item.project?.name ?? item.projectName ?? null,
    expenseId: item.id,
    expenseType: item.expenseType,
    travelerUserId: item.travelerUserId,
    travelerName: item.travelerName,
    currencyCode: item.currencyCode,
    billingStatus: item.billingStatus,
    amountUsd: item.amountUsd ? item.amountUsd.toString() : null,
  }));
}

function classify(type: string | null): "flight" | "hotel" | "other" {
  const value = type?.toLowerCase() ?? "";
  if (value.includes("flight")) return "flight";
  if (value.includes("hotel") || value.includes("stay")) return "hotel";
  return "other";
}

export async function buildOverview(userId: string | undefined, filters: TravelReportFilters) {
  const [bookings, rows] = await Promise.all([
    db.travelBooking.findMany({ where: bookingWhere(userId, filters), select: { id: true, bookingNumber: true, supplierName: true, bookingType: true, bookingDate: true, status: true, updatedAt: true, _count: { select: { expenses: true } } }, orderBy: { updatedAt: "desc" }, take: EXPORT_ROW_LIMIT }),
    fetchExpenseRows(userId, filters),
  ]);
  const flight = bookings.filter((booking) => classify(booking.bookingType) === "flight").length;
  const hotel = bookings.filter((booking) => classify(booking.bookingType) === "hotel").length;
  const pending = bookings.filter((booking) => booking.status === TravelBookingStatus.DRAFT).length;
  const cancelled = bookings.filter((booking) => booking.status === TravelBookingStatus.CANCELLED).length;
  const projects = projectExpenses(rows);
  const pendingBilling = rows.filter((row) => row.billingStatus === "NOT_BILLED").length;
  const recent = bookings.slice(0, 5);
  const recentTravelers = await db.travelBooking.findMany({
    where: { ...(userId ? { createdById: userId } : {}), id: { in: recent.map((booking) => booking.id) } },
    select: { id: true, expenses: { select: { travelerUserId: true } } },
  });
  const travelerCounts = new Map(recentTravelers.map((booking) => [booking.id, countTravelers(booking.expenses)]));
  return {
    dateBasis: "Booking Date",
    currency: "USD",
    cards: {
      totalBookings: { label: "Total bookings", kind: "count", value: bookings.length },
      flightBookings: { label: "Flight bookings", kind: "count", value: flight },
      hotelBookings: { label: "Hotel bookings", kind: "count", value: hotel },
      pendingBookings: { label: "Pending bookings (draft)", kind: "count", value: pending },
      cancelledBookings: { label: "Cancelled bookings", kind: "count", value: cancelled },
      totalTravelExpenses: { label: "Total travel expenses", kind: "amount", value: projects.grandTotalUsd, currency: "USD" },
      pendingBilling: { label: "Pending billing (expenses)", kind: "count", value: pendingBilling },
    },
    coverage: projects.coverage,
    projectTotals: projects.rows,
    recentBookings: recent.map((booking) => ({ id: booking.id, bookingNumber: booking.bookingNumber, supplierName: booking.supplierName, bookingType: booking.bookingType, bookingDate: dayOf(booking.bookingDate), status: booking.status, expenseCount: booking._count.expenses, travelerCount: travelerCounts.get(booking.id) ?? 0 })),
  };
}

type BuiltReport = { title: string; dateBasis: string; currency: string; columns: ReportColumn[]; rows: ReportTable["rows"]; totals: Record<string, string>; coverage: ReturnType<typeof coverageOf> };

export async function buildExpenseReport(type: Exclude<TravelReportType, "payments" | "refunds">, userId: string | undefined, filters: TravelReportFilters): Promise<BuiltReport> {
  const rows = await fetchExpenseRows(userId, filters);
  const coverage = coverageOf(rows);
  const common = { dateBasis: "Booking Date", currency: "USD", coverage };
  if (type === "monthly") {
    const result = monthlyExpenses(rows);
    return { ...common, title: "Monthly expenses", columns: [{ key: "label", label: "Month" }, { key: "count", label: "Expenses" }, { key: "totalUsd", label: "Total (USD)" }, { key: "missingConversion", label: "Missing conversion" }], rows: result.rows, totals: { grandTotalUsd: result.grandTotalUsd } };
  }
  if (type === "daily") {
    const result = dailyExpenses(rows);
    return { ...common, title: "Daily expense breakdown", columns: [{ key: "label", label: "Booking date" }, { key: "count", label: "Expenses" }, { key: "totalUsd", label: "Total (USD)" }, { key: "missingConversion", label: "Missing conversion" }], rows: result.rows, totals: { grandTotalUsd: result.grandTotalUsd } };
  }
  if (type === "project") {
    const result = projectExpenses(rows);
    return { ...common, title: "Project-wise expenses", columns: [{ key: "label", label: "Project" }, { key: "count", label: "Expenses" }, { key: "totalUsd", label: "Allocated/expense total (USD)" }, { key: "missingConversion", label: "Missing conversion" }], rows: result.rows, totals: { grandTotalUsd: result.grandTotalUsd } };
  }
  if (type === "expense-type") {
    const result = expenseTypeExpenses(rows);
    return { ...common, title: "Expense type", columns: [{ key: "label", label: "Expense type" }, { key: "count", label: "Expenses" }, { key: "totalUsd", label: "Total (USD)" }, { key: "missingConversion", label: "Missing conversion" }], rows: result.rows, totals: { grandTotalUsd: result.grandTotalUsd } };
  }
  if (type === "employee") {
    const result = employeeExpenses(rows);
    return { ...common, title: "Employee-wise expenses", columns: [{ key: "label", label: "Traveler" }, { key: "count", label: "Expenses" }, { key: "totalUsd", label: "Allocated/expense total (USD)" }, { key: "missingConversion", label: "Missing conversion" }], rows: result.rows, totals: { grandTotalUsd: result.grandTotalUsd } };
  }
  // billing status by project
  const result = billingStatusByProject(rows);
  const statusColumns: ReportColumn[] = result.statuses.map((status) => ({ key: `status_${status}`, label: status }));
  const flatRows = result.rows.map((row) => ({ label: row.projectName, ...Object.fromEntries(result.statuses.map((status) => [`status_${status}`, row.byStatus[status]])), totalUsd: row.totalUsd }));
  return { ...common, title: "Billing status by project", columns: [{ key: "label", label: "Project" }, ...statusColumns, { key: "totalUsd", label: "Total (USD)" }], rows: flatRows, totals: { grandTotalUsd: result.grandTotalUsd } };
}

export async function buildPaymentsReport(userId: string | undefined, filters: TravelReportFilters): Promise<BuiltReport> {
  // Each payment transaction is counted once; the date basis is the payment date.
  const transactions = await db.travelPaymentTransaction.findMany({
    where: { booking: bookingWhere(userId, filters), ...(filters.currency ? { currencyCode: filters.currency } : {}) },
    include: { allocations: true, booking: { select: { bookingNumber: true } } },
    take: EXPORT_ROW_LIMIT, orderBy: { createdAt: "asc" },
  });
  let grand = new Prisma.Decimal(0);
  const rows = transactions.map((transaction) => {
    const allocated = transaction.allocations.reduce((sum, allocation) => sum.plus(allocation.amount), new Prisma.Decimal(0));
    grand = grand.plus(transaction.amount);
    return {
      bookingNumber: transaction.booking.bookingNumber ?? "—",
      source: transaction.source,
      externalId: transaction.externalId ?? "—",
      amount: transaction.amount.toString(),
      currency: transaction.currencyCode,
      allocated: allocated.toString(),
      available: transaction.amount.minus(allocated).toString(),
      paymentDate: transaction.paymentDate ? transaction.paymentDate.toISOString().slice(0, 10) : "—",
    };
  });
  return {
    title: "Payments", dateBasis: "Payment Date", currency: "mixed (per transaction)",
    columns: [{ key: "bookingNumber", label: "Booking #" }, { key: "source", label: "Source" }, { key: "externalId", label: "External ID" }, { key: "amount", label: "Transaction amount" }, { key: "currency", label: "Currency" }, { key: "allocated", label: "Allocated" }, { key: "available", label: "Unallocated" }, { key: "paymentDate", label: "Payment date" }],
    rows,
    totals: { transactionCount: String(transactions.length), grandTotalTransactions: grand.toFixed(2) },
    coverage: { total: transactions.length, converted: transactions.length, missingConversion: 0, missingDate: transactions.filter((transaction) => !transaction.paymentDate).length },
  };
}

export async function buildRefundsReport(userId: string | undefined, filters: TravelReportFilters): Promise<BuiltReport> {
  const refunds = await db.travelRefund.findMany({
    where: { booking: bookingWhere(userId, filters), ...(filters.currency ? { currencyCode: filters.currency } : {}) },
    include: { receipts: true, booking: { select: { bookingNumber: true } } },
    take: EXPORT_ROW_LIMIT, orderBy: { createdAt: "asc" },
  });
  let expectedTotal = new Prisma.Decimal(0);
  let receivedTotal = new Prisma.Decimal(0);
  const rows = refunds.map((refund) => {
    const received = refund.receipts.reduce((sum, receipt) => sum.plus(receipt.amount), new Prisma.Decimal(0));
    if (refund.expectedAmount) expectedTotal = expectedTotal.plus(refund.expectedAmount);
    receivedTotal = receivedTotal.plus(received);
    const lastReceipt = refund.receipts.map((receipt) => receipt.receivedDate).filter(Boolean).sort().at(-1) ?? null;
    return {
      bookingNumber: refund.booking.bookingNumber ?? "—",
      status: refund.status,
      currency: refund.currencyCode,
      expected: refund.expectedAmount ? refund.expectedAmount.toString() : "—",
      received: received.toString(),
      lastReceiptDate: lastReceipt ? new Date(lastReceipt).toISOString().slice(0, 10) : "—",
    };
  });
  return {
    title: "Refunds", dateBasis: "Refund Receipt Date", currency: "mixed (per refund)",
    columns: [{ key: "bookingNumber", label: "Booking #" }, { key: "status", label: "Status" }, { key: "currency", label: "Currency" }, { key: "expected", label: "Expected" }, { key: "received", label: "Received" }, { key: "lastReceiptDate", label: "Last receipt" }],
    rows,
    totals: { refundCount: String(refunds.length), expectedTotal: expectedTotal.toFixed(2), receivedTotal: receivedTotal.toFixed(2) },
    coverage: { total: refunds.length, converted: refunds.length, missingConversion: 0, missingDate: 0 },
  };
}

export async function buildReport(type: TravelReportType, userId: string | undefined, filters: TravelReportFilters): Promise<BuiltReport> {
  if (type === "payments") return buildPaymentsReport(userId, filters);
  if (type === "refunds") return buildRefundsReport(userId, filters);
  return buildExpenseReport(type, userId, filters);
}

// All Bookings export: one row per traveler expense (the export's explicit row grain), within the
// scoped filters. Returns null when the limit is exceeded so the caller can ask to narrow filters.
function billTypeLabel(value: string | null | undefined): string {
  return value === "INTERNAL" ? "Internal" : value === "EXTERNAL" ? "External" : "—";
}

function paymentSourceLabel(value: string | null | undefined): string {
  return value === "PLEO" ? "Pleo" : value === "THIRD_PARTY" ? "Third party" : "—";
}

export async function buildBookingsExport(userId: string | undefined, filters: TravelReportFilters): Promise<{ overLimit: true } | { overLimit: false; columns: ReportColumn[]; rows: ReportTable["rows"]; rowGrain: string }> {
  const count = await db.travelExpense.count({ where: { booking: bookingWhere(userId, filters), ...(filters.projectId ? { projectId: filters.projectId } : {}), ...(filters.employeeId ? { travelerUserId: filters.employeeId } : {}), ...(filters.expenseType ? { expenseType: { equals: filters.expenseType, mode: "insensitive" } } : {}), ...(filters.billingStatus ? { billingStatus: filters.billingStatus } : {}), ...(filters.currency ? { currencyCode: filters.currency } : {}) } });
  if (count > EXPORT_ROW_LIMIT) return { overLimit: true };
  const rows = await fetchExpenseRows(userId, filters);
  const bookingNumbers = await db.travelBooking.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.bookingId))] } }, select: { id: true, bookingNumber: true, supplierName: true, billType: true, approvedByName: true, paymentSource: true } });
  const bookingMap = new Map(bookingNumbers.map((booking) => [booking.id, booking]));
  return {
    overLimit: false,
    rowGrain: "One row per traveler expense",
    columns: [
      { key: "bookingNumber", label: "Booking #" }, { key: "supplierName", label: "Supplier" }, { key: "bookingType", label: "Type" },
      { key: "bookingDate", label: "Booking date" }, { key: "status", label: "Booking status" }, { key: "traveler", label: "Traveler" },
      { key: "project", label: "Project" }, { key: "expenseType", label: "Expense type" }, { key: "currency", label: "Currency" },
      { key: "amountUsd", label: "Amount (USD)" }, { key: "billingStatus", label: "Billing status" },
      { key: "billType", label: "Bill type" }, { key: "paymentSource", label: "Payment source" }, { key: "approvedBy", label: "Approved by" },
    ],
    rows: rows.map((row) => ({
      bookingNumber: bookingMap.get(row.bookingId)?.bookingNumber ?? "—",
      supplierName: bookingMap.get(row.bookingId)?.supplierName ?? "—",
      bookingType: row.bookingType ?? "—",
      bookingDate: row.bookingDate ?? "—",
      status: row.bookingStatus,
      traveler: row.travelerName ?? "—",
      project: row.projectName ?? "—",
      expenseType: row.expenseType ?? "—",
      currency: row.currencyCode ?? "—",
      amountUsd: row.amountUsd ?? "(not converted)",
      billingStatus: row.billingStatus,
      billType: billTypeLabel(bookingMap.get(row.bookingId)?.billType),
      paymentSource: paymentSourceLabel(bookingMap.get(row.bookingId)?.paymentSource),
      approvedBy: bookingMap.get(row.bookingId)?.approvedByName ?? "—",
    })),
  };
}
