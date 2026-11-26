// Pure Travel reporting calculations and historical workbook reconciliation groupings.
// No database or server-only imports so it can be unit tested and reused by both the live reports
// and the Phase 0 reconciliation fixtures. Monetary values are Prisma.Decimal to preserve
// precision through aggregation; rounding is applied only at the display/export edge.
//
// Reporting grain and rules (documented per metric where they apply):
// - Booking metrics count DISTINCT supplier bookings (a reservation with N traveler expenses is 1).
// - Expense metrics SUM traveler-expense converted USD amounts; a missing conversion is NEVER
//   treated as zero — it is excluded from the sum and counted in `missingConversion` coverage.
// - Default expense reporting basis is Booking Date; Month is DERIVED from it.
// - Historical converted amounts are read from stored snapshots, so current-rate changes never
//   alter them (the caller passes the stored amountUsd).
import { Prisma } from "@/generated/prisma/client";
import { deriveMonth } from "@/lib/travel-rules";

type Money = Prisma.Decimal | string | number | null | undefined;
const D = (value: Money) => new Prisma.Decimal(value ?? 0);

export type ReportExpenseRow = {
  bookingId: string;
  bookingStatus: string;
  bookingType: string | null;
  bookingDate: string | null; // yyyy-mm-dd
  // Legacy workbook Month label, preserved verbatim (case included) for historical inclusion only.
  monthLabel: string | null;
  projectId: string | null;
  projectName: string | null;
  expenseId: string;
  expenseType: string | null;
  travelerUserId: string | null;
  travelerName: string | null;
  currencyCode: string | null;
  billingStatus: string;
  amountUsd: string | null; // stored converted snapshot; null means not converted
};

export type Coverage = { total: number; converted: number; missingConversion: number; missingDate: number };

export function coverageOf(rows: ReportExpenseRow[]): Coverage {
  let converted = 0;
  let missingConversion = 0;
  let missingDate = 0;
  for (const row of rows) {
    if (row.amountUsd === null) missingConversion += 1; else converted += 1;
    if (!row.bookingDate) missingDate += 1;
  }
  return { total: rows.length, converted, missingConversion, missingDate };
}

// Sum only converted amounts; missing conversions are excluded (and surfaced via coverage).
function sumUsd(rows: ReportExpenseRow[]): Prisma.Decimal {
  return rows.reduce((total, row) => (row.amountUsd === null ? total : total.plus(D(row.amountUsd))), new Prisma.Decimal(0));
}

type GroupResult = { rows: Array<{ key: string; label: string; count: number; totalUsd: string; missingConversion: number }>; grandTotalUsd: string; coverage: Coverage };

function groupBy(rows: ReportExpenseRow[], keyOf: (row: ReportExpenseRow) => { key: string; label: string }): GroupResult {
  const map = new Map<string, { label: string; items: ReportExpenseRow[] }>();
  for (const row of rows) {
    const { key, label } = keyOf(row);
    const entry = map.get(key) ?? { label, items: [] };
    entry.items.push(row);
    map.set(key, entry);
  }
  const grouped = [...map.entries()].map(([key, entry]) => {
    const cov = coverageOf(entry.items);
    return { key, label: entry.label, count: entry.items.length, totalUsd: sumUsd(entry.items).toFixed(2), missingConversion: cov.missingConversion };
  }).sort((a, b) => Number(b.totalUsd) - Number(a.totalUsd));
  return { rows: grouped, grandTotalUsd: sumUsd(rows).toFixed(2), coverage: coverageOf(rows) };
}

export function monthlyExpenses(rows: ReportExpenseRow[]): GroupResult {
  return groupBy(rows, (row) => { const month = deriveMonth(row.bookingDate); return { key: month ?? "UNDATED", label: month ?? "Undated" }; });
}

export function dailyExpenses(rows: ReportExpenseRow[]): GroupResult {
  return groupBy(rows, (row) => ({ key: row.bookingDate ?? "UNDATED", label: row.bookingDate ?? "Undated" }));
}

export function projectExpenses(rows: ReportExpenseRow[]): GroupResult {
  return groupBy(rows, (row) => ({ key: row.projectId ?? "UNASSIGNED", label: row.projectName ?? "Unassigned" }));
}

export function expenseTypeExpenses(rows: ReportExpenseRow[]): GroupResult {
  return groupBy(rows, (row) => { const type = row.expenseType?.trim() || "Unspecified"; return { key: type, label: type }; });
}

export function employeeExpenses(rows: ReportExpenseRow[]): GroupResult {
  return groupBy(rows, (row) => ({ key: row.travelerUserId ?? "UNASSIGNED", label: row.travelerName ?? "Unassigned" }));
}

// Billing status by project: a matrix of project × billing status, each cell summing converted USD.
export function billingStatusByProject(rows: ReportExpenseRow[]): { rows: Array<{ projectId: string | null; projectName: string; byStatus: Record<string, string>; totalUsd: string }>; statuses: string[]; grandTotalUsd: string; coverage: Coverage } {
  const statuses = [...new Set(rows.map((row) => row.billingStatus))].sort();
  const map = new Map<string, { projectName: string; items: ReportExpenseRow[] }>();
  for (const row of rows) {
    const key = row.projectId ?? "UNASSIGNED";
    const entry = map.get(key) ?? { projectName: row.projectName ?? "Unassigned", items: [] };
    entry.items.push(row);
    map.set(key, entry);
  }
  const projectRows = [...map.entries()].map(([key, entry]) => {
    const byStatus: Record<string, string> = {};
    for (const status of statuses) byStatus[status] = sumUsd(entry.items.filter((row) => row.billingStatus === status)).toFixed(2);
    return { projectId: key === "UNASSIGNED" ? null : key, projectName: entry.projectName, byStatus, totalUsd: sumUsd(entry.items).toFixed(2) };
  }).sort((a, b) => Number(b.totalUsd) - Number(a.totalUsd));
  return { rows: projectRows, statuses, grandTotalUsd: sumUsd(rows).toFixed(2), coverage: coverageOf(rows) };
}

// ---- Historical workbook reconciliation (Phase 0) ----
// These operate on the SAME ReportExpenseRow shape but preserve the workbook's exact filter
// semantics: a legacy Month label match (case preserved) combined with the set of selected Booking
// Dates. Displayed workbook values are TARGETS until a migrated dataset is independently reconciled.

export const WORKBOOK_RECONCILIATION_TARGETS = {
  billingStatusByProject: "11544.45",
  expenseTypeByProject: "11544.45",
  dailyExpenseBreakdown: "343891.47",
} as const;

export type WorkbookFilter = { month: string | null; selectedDates: Set<string> | null };

function applyWorkbookFilter(rows: ReportExpenseRow[], filter: WorkbookFilter): ReportExpenseRow[] {
  return rows.filter((row) => {
    if (filter.month !== null && row.monthLabel !== filter.month) return false;
    if (filter.selectedDates && !(row.bookingDate ? filter.selectedDates.has(row.bookingDate) : filter.selectedDates.has("__blank__"))) return false;
    return true;
  });
}

export function reconcileBillingStatusByProject(rows: ReportExpenseRow[], filter: WorkbookFilter) {
  return billingStatusByProject(applyWorkbookFilter(rows, filter));
}

export function reconcileExpenseTypeByProject(rows: ReportExpenseRow[], filter: WorkbookFilter) {
  const filtered = applyWorkbookFilter(rows, filter);
  // project × expense type matrix.
  const types = [...new Set(filtered.map((row) => row.expenseType?.trim() || "Unspecified"))].sort();
  const map = new Map<string, { projectName: string; items: ReportExpenseRow[] }>();
  for (const row of filtered) {
    const key = row.projectId ?? "UNASSIGNED";
    const entry = map.get(key) ?? { projectName: row.projectName ?? "Unassigned", items: [] };
    entry.items.push(row);
    map.set(key, entry);
  }
  const projectRows = [...map.entries()].map(([key, entry]) => {
    const byType: Record<string, string> = {};
    for (const type of types) byType[type] = sumUsd(entry.items.filter((row) => (row.expenseType?.trim() || "Unspecified") === type)).toFixed(2);
    return { projectId: key === "UNASSIGNED" ? null : key, projectName: entry.projectName, byType, totalUsd: sumUsd(entry.items).toFixed(2) };
  });
  return { rows: projectRows, types, grandTotalUsd: sumUsd(filtered).toFixed(2) };
}

export function reconcileDailyExpenseBreakdown(rows: ReportExpenseRow[], filter: WorkbookFilter) {
  const filtered = applyWorkbookFilter(rows, filter);
  const types = [...new Set(filtered.map((row) => row.expenseType?.trim() || "Unspecified"))].sort();
  const map = new Map<string, ReportExpenseRow[]>();
  for (const row of filtered) {
    const key = row.bookingDate ?? "UNDATED";
    map.set(key, [...(map.get(key) ?? []), row]);
  }
  const dayRows = [...map.entries()].map(([date, items]) => {
    const byType: Record<string, string> = {};
    for (const type of types) byType[type] = sumUsd(items.filter((row) => (row.expenseType?.trim() || "Unspecified") === type)).toFixed(2);
    return { date, byType, totalUsd: sumUsd(items).toFixed(2) };
  }).sort((a, b) => a.date.localeCompare(b.date));
  return { rows: dayRows, types, grandTotalUsd: sumUsd(filtered).toFixed(2) };
}
