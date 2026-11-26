import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ReportExpenseRow, coverageOf, monthlyExpenses, projectExpenses, billingStatusByProject,
  reconcileBillingStatusByProject, reconcileExpenseTypeByProject, reconcileDailyExpenseBreakdown,
  WORKBOOK_RECONCILIATION_TARGETS,
} from "./travel-reconciliation";

function row(overrides: Partial<ReportExpenseRow>): ReportExpenseRow {
  return {
    bookingId: "b1", bookingStatus: "FINALIZED", bookingType: "Hotels", bookingDate: "2026-08-01", monthLabel: "NOV",
    projectId: "p1", projectName: "Project One", expenseId: `e${Math.random()}`, expenseType: "Hotels",
    travelerUserId: "t1", travelerName: "Traveler One", currencyCode: "EUR", billingStatus: "BILLED", amountUsd: "100",
    ...overrides,
  };
}

const rows: ReportExpenseRow[] = [
  row({ expenseId: "e1", amountUsd: "100", billingStatus: "BILLED", expenseType: "Hotels" }),
  row({ expenseId: "e2", amountUsd: "50", billingStatus: "NOT_BILLED", expenseType: "Flights" }),
  row({ expenseId: "e3", amountUsd: null, bookingDate: "2026-08-02" }), // missing conversion
];

test("coverage counts missing conversions and never treats them as zero", () => {
  const coverage = coverageOf(rows);
  assert.equal(coverage.total, 3);
  assert.equal(coverage.converted, 2);
  assert.equal(coverage.missingConversion, 1);
  const monthly = monthlyExpenses(rows);
  assert.equal(monthly.grandTotalUsd, "150.00"); // 100 + 50; the null is excluded, not zero-summed
});

test("monthly groups by DERIVED month from Booking Date", () => {
  const monthly = monthlyExpenses(rows);
  assert.equal(monthly.rows.length, 1);
  assert.equal(monthly.rows[0].label, "AUG"); // derived from 2026-08, not the legacy NOV label
});

test("project and billing-status-by-project matrices subtotal correctly", () => {
  const project = projectExpenses(rows);
  assert.equal(project.rows[0].totalUsd, "150.00");
  const billing = billingStatusByProject(rows);
  const p1 = billing.rows.find((entry) => entry.projectId === "p1")!;
  assert.equal(p1.byStatus["BILLED"], "100.00");
  assert.equal(p1.byStatus["NOT_BILLED"], "50.00");
  assert.equal(billing.grandTotalUsd, "150.00");
});

test("workbook reconciliation preserves the legacy Month-label case and selected dates", () => {
  const withOtherCase = [...rows, row({ expenseId: "e4", monthLabel: "Nov", amountUsd: "999" })];
  const filter = { month: "NOV", selectedDates: new Set(["2026-08-01", "2026-08-02"]) };
  // The "Nov" (different case) row is excluded; only the three NOV rows remain.
  const billing = reconcileBillingStatusByProject(withOtherCase, filter);
  assert.equal(billing.grandTotalUsd, "150.00");
  const byType = reconcileExpenseTypeByProject(withOtherCase, filter);
  assert.equal(byType.grandTotalUsd, "150.00");
  assert.ok(byType.types.includes("Hotels"));
  const daily = reconcileDailyExpenseBreakdown(withOtherCase, filter);
  assert.equal(daily.rows.length, 2); // 2026-08-01 and 2026-08-02
  assert.equal(daily.grandTotalUsd, "150.00");
});

test("workbook displayed totals are preserved as reconciliation targets", () => {
  assert.equal(WORKBOOK_RECONCILIATION_TARGETS.billingStatusByProject, "11544.45");
  assert.equal(WORKBOOK_RECONCILIATION_TARGETS.expenseTypeByProject, "11544.45");
  assert.equal(WORKBOOK_RECONCILIATION_TARGETS.dailyExpenseBreakdown, "343891.47");
});
