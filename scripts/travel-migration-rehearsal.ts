/**
 * Phase 5 historical migration rehearsal + Summary reconciliation harness.
 *
 * Reads a READ-ONLY copy of the Phase 0 workbook, normalizes the Bookings candidate rows to the
 * SAME ReportExpenseRow shape the live Travel reports use, and reproduces the three workbook
 * Summary controls through the application's own reconciliation functions
 * (src/lib/travel-reconciliation.ts) using the Phase 0 verified filter context.
 *
 * It never writes to the workbook or the database. Run:
 *   npx tsx scripts/travel-migration-rehearsal.ts "<path-to-workbook.xlsx>"
 */
import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import {
  type ReportExpenseRow,
  reconcileBillingStatusByProject,
  reconcileExpenseTypeByProject,
  reconcileDailyExpenseBreakdown,
  WORKBOOK_RECONCILIATION_TARGETS,
} from "../src/lib/travel-reconciliation";

const path = process.argv[2] ?? "C:/Users/Hari Keerthi/Downloads/Common Tracker AUG-DEC26_0506.xlsx";

// Phase 0 verified pivot filter context for Billing Status/Expense Type by Project:
// Month page filter = NOV, and the Booking-Date page filter SELECTED exactly these 88 dates
// (plus blank) — extracted from the pivot definition in Phase 0. Nov 3–23 were deselected.
const SELECTED_DATES = new Set<string>([
  ...Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, "0")}`),
  "2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04", "2026-09-05", "2026-09-08", "2026-09-11", "2026-09-12",
  "2026-09-13", "2026-09-14", "2026-09-16", "2026-09-18", "2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22",
  "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-27", "2026-09-28", "2026-09-29", "2026-09-30",
  ...Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`),
  "2026-11-01", "2026-11-02",
  "__blank__",
]);
// Daily Expense Breakdown static snapshot window: 26-Sep plus all of October.
const DAILY_WINDOW = new Set<string>(["2026-09-26", ...Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`)]);

function isoDay(cell: unknown): string | null {
  // Timezone-safe: convert the Excel serial via SSF (UTC-free y/m/d), matching the import parser.
  if (typeof cell === "number" && Number.isFinite(cell)) {
    const parsed = XLSX.SSF.parse_date_code(cell);
    if (!parsed || !parsed.y) return null;
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${parsed.y}-${pad(parsed.m)}-${pad(parsed.d)}`;
  }
  if (typeof cell === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell)) return cell;
  return null;
}

function main() {
  const bytes = readFileSync(path);
  const workbook = XLSX.read(bytes, { type: "buffer", cellDates: false });
  const sheet = workbook.Sheets["Bookings"];
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  const dataRows = aoa.slice(1); // skip header row

  // Column indices from the Phase 0 mapping (0-based):
  // B=1 PROJECT ID, D=3 EXPENSE TYPE, H=7 BOOKING DATE, I=8 Month, U=20 AMT IN USD, Y=24 Billing Status, S=18 CURRENCY
  const rows: ReportExpenseRow[] = [];
  let undated = 0;
  const currencies = new Set<string>();
  dataRows.forEach((raw, index) => {
    const arr = raw as unknown[];
    const projectId = arr[1] == null ? null : String(arr[1]).trim();
    if (!projectId) return; // candidate row rule: PROJECT ID present
    const bookingDate = isoDay(arr[7]);
    if (!bookingDate) undated += 1;
    const currency = arr[18] == null ? null : String(arr[18]).trim();
    if (currency) currencies.add(currency);
    const usd = arr[20];
    rows.push({
      bookingId: `src-${index + 2}`,
      bookingStatus: "FINALIZED",
      bookingType: arr[3] == null ? null : String(arr[3]).trim(),
      bookingDate,
      monthLabel: arr[8] == null ? null : String(arr[8]).trim(),
      projectId,
      projectName: projectId,
      expenseId: `e-${index + 2}`,
      expenseType: arr[3] == null ? null : String(arr[3]).trim(),
      travelerUserId: null,
      travelerName: null,
      currencyCode: currency,
      billingStatus: arr[24] == null ? "(blank)" : String(arr[24]).trim(),
      amountUsd: typeof usd === "number" ? String(usd) : (typeof usd === "string" && usd.trim() ? usd.trim() : null),
    });
  });

  console.log("=== SOURCE-ROW CHECKPOINT ===");
  console.log("Candidate rows (PROJECT ID present):", rows.length, "(Phase 0 checkpoint: 3,241)");
  console.log("Undated candidate rows:", undated, "(Phase 0 checkpoint: 3)");
  console.log("Distinct currencies:", currencies.size, [...currencies].join(", "), "(Phase 0 checkpoint: 13)");

  const pivotFilter = { month: "NOV", selectedDates: SELECTED_DATES };
  const billing = reconcileBillingStatusByProject(rows, pivotFilter);
  const expenseType = reconcileExpenseTypeByProject(rows, pivotFilter);
  const daily = reconcileDailyExpenseBreakdown(rows, { month: null, selectedDates: DAILY_WINDOW });

  console.log("\n=== CONTROL RECONCILIATIONS (via app reconciliation functions) ===");
  const report = (name: string, computed: string, target: string) => {
    const variance = (Number(computed) - Number(target)).toFixed(2);
    console.log(`${name}: workbook target $${target} | recomputed $${computed} | variance $${variance}`);
  };
  report("Billing Status by Project", billing.grandTotalUsd, WORKBOOK_RECONCILIATION_TARGETS.billingStatusByProject);
  report("Expense Type by Project", expenseType.grandTotalUsd, WORKBOOK_RECONCILIATION_TARGETS.expenseTypeByProject);
  report("Daily Expense Breakdown", daily.grandTotalUsd, WORKBOOK_RECONCILIATION_TARGETS.dailyExpenseBreakdown);

  console.log("\nBilling-by-project subtotals:");
  for (const row of billing.rows) console.log(`  ${row.projectName}: ${JSON.stringify(row.byStatus)} total ${row.totalUsd}`);
}

main();
