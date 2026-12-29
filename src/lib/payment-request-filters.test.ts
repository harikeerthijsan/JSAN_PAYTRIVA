import assert from "node:assert/strict";
import test from "node:test";
import { paymentRequestFilters } from "./payment-request-filters";

test("approvers can list their own and assigned pending requests, not all requests", () => {
  const result = paymentRequestFilters(new URL("https://example.test/api/payment-requests"), { id: "approver-1", readAll: false, canApprove: true });
  assert.ok(!("error" in result));
  assert.deepEqual(result.where.AND, [{ OR: [{ requestorId: "approver-1" }, { status: "PENDING_APPROVAL", approvalAssignments: { some: { approverId: "approver-1", resolvedAt: null } } }] }]);
});

test("header filters apply to the query and reject invalid amounts", () => {
  const result = paymentRequestFilters(new URL("https://example.test/api/payment-requests?transactionId=ABC&requestor=Lee&dueOn=2026-12-30&invoiceAmount=125.50"), { id: "x", readAll: true });
  assert.ok(!("error" in result));
  assert.deepEqual(result.where.transactionId, { contains: "ABC", mode: "insensitive" });
  assert.deepEqual(result.where.requestor, { fullName: { contains: "Lee", mode: "insensitive" } });
  assert.equal(result.where.invoiceAmount && typeof result.where.invoiceAmount === "object" && "equals" in result.where.invoiceAmount && result.where.invoiceAmount.equals?.toString(), "125.5");
  const invalid = paymentRequestFilters(new URL("https://example.test/api/payment-requests?invoiceAmount=bad"), { id: "x", readAll: true });
  assert.ok("error" in invalid);
});
