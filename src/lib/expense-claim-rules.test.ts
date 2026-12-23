import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateClaimUpdate, isClaimable, normalizeAmount } from "./expense-claim-rules";

const base = { expenseNumber: "EXP-1", comment: "", approvedAmount: "", approvedCurrency: "" };

test("expense claims: only finalized external bookings are claimable", () => {
  assert.equal(isClaimable({ status: "FINALIZED", billType: "EXTERNAL" }), true);
  assert.equal(isClaimable({ status: "FINALIZED", billType: "INTERNAL" }), false);
  assert.equal(isClaimable({ status: "DRAFT", billType: "EXTERNAL" }), false);
  assert.equal(isClaimable({ status: "FINALIZED", billType: null }), false);
});

test("expense claims: approved needs amount and currency; hold and reject need a reason", () => {
  const approved = evaluateClaimUpdate(null, { ...base, status: "APPROVED" });
  assert.equal(approved.ok, false);
  if (!approved.ok) assert.deepEqual(Object.keys(approved.fields).sort(), ["approvedAmount", "approvedCurrency"]);
  const ok = evaluateClaimUpdate(null, { ...base, status: "APPROVED", approvedAmount: "0120.50", approvedCurrency: "usd" });
  assert.deepEqual(ok, { ok: true, change: { expenseNumber: "EXP-1", status: "APPROVED", approvedAmount: "120.5", approvedCurrency: "USD", comment: null } });
  for (const status of ["ON_HOLD", "REJECTED"] as const) {
    const result = evaluateClaimUpdate(null, { ...base, status });
    assert.equal(result.ok, false);
    assert.equal(evaluateClaimUpdate(null, { ...base, status, comment: "Client asked for receipts" }).ok, true);
  }
  assert.equal(evaluateClaimUpdate(null, { ...base, status: "APPROVED", approvedAmount: "0", approvedCurrency: "USD" }).ok, false);
});

test("expense claims: changing an approved claim needs a reason, and empty updates are refused", () => {
  const current = { expenseNumber: "EXP-1", status: "APPROVED" as const, approvedAmount: "100.000000", approvedCurrency: "USD" };
  assert.equal(evaluateClaimUpdate(current, { ...base, status: "APPROVED", approvedAmount: "90", approvedCurrency: "USD" }).ok, false);
  assert.equal(evaluateClaimUpdate(current, { ...base, status: "APPROVED", approvedAmount: "90", approvedCurrency: "USD", comment: "Client revised" }).ok, true);
  assert.equal(evaluateClaimUpdate(current, { ...base, status: "APPROVED", approvedAmount: "100", approvedCurrency: "USD" }).ok, false);
  assert.equal(evaluateClaimUpdate(current, { ...base, status: "APPROVED", approvedAmount: "100", approvedCurrency: "USD", comment: "Paid next week" }).ok, true);
  assert.equal(evaluateClaimUpdate({ ...current, status: "SUBMITTED", approvedAmount: null, approvedCurrency: null }, { ...base, status: "IN_PROGRESS" }).ok, true);
});

test("expense claims: amounts compare by value", () => {
  assert.equal(normalizeAmount("0100.500000"), "100.5");
  assert.equal(normalizeAmount("100.000"), "100");
  assert.equal(normalizeAmount("0.25"), "0.25");
});
