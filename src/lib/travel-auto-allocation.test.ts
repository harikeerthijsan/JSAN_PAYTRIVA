import { test } from "node:test";
import assert from "node:assert/strict";
import { planAutoAllocations } from "./travel-auto-allocation";

test("auto allocation: each traveler gets their amount in the payment currency", () => {
  assert.deepEqual(planAutoAllocations("300.00", "eur", [
    { id: "a", currencyCode: "EUR", amountLocal: "100.000000" },
    { id: "b", currencyCode: "EUR", amountLocal: "200" },
  ]), [{ expenseId: "a", amount: "100" }, { expenseId: "b", amount: "200" }]);
});

test("auto allocation: never more than was paid, and other currencies are skipped", () => {
  assert.deepEqual(planAutoAllocations("150", "USD", [
    { id: "a", currencyCode: "GBP", amountLocal: "100" },
    { id: "b", currencyCode: "USD", amountLocal: "100.5" },
    { id: "c", currencyCode: "USD", amountLocal: "100" },
    { id: "d", currencyCode: "USD", amountLocal: null },
  ]), [{ expenseId: "b", amount: "100.5" }, { expenseId: "c", amount: "49.5" }]);
  assert.deepEqual(planAutoAllocations("0", "USD", [{ id: "a", currencyCode: "USD", amountLocal: "1" }]), []);
  assert.deepEqual(planAutoAllocations("not a number", "USD", [{ id: "a", currencyCode: "USD", amountLocal: "1" }]), []);
});
