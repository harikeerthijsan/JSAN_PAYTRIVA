import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateNights, countTravelers, deriveMonth, evaluateFinalization, isStayType, isTicketType, splitTravelAmount, type RuleBooking, type RuleExpense } from "./travel-rules";

test("deriveMonth returns the three-letter month from Booking Date", () => {
  assert.equal(deriveMonth("2026-08-01"), "AUG");
  assert.equal(deriveMonth("2026-11-23"), "NOV");
  assert.equal(deriveMonth("2026-01-15"), "JAN");
  assert.equal(deriveMonth(null), null);
  assert.equal(deriveMonth("not-a-date"), null);
});

test("calculateNights is the calendar-day difference and flags reversed dates", () => {
  assert.deepEqual(calculateNights("2026-08-01", "2026-08-03"), { nights: 2, reversed: false });
  assert.deepEqual(calculateNights("2026-08-01", "2026-08-01"), { nights: 0, reversed: false });
  assert.deepEqual(calculateNights("2026-08-05", "2026-08-02"), { nights: -3, reversed: true });
  assert.deepEqual(calculateNights("2026-08-01", null), { nights: null, reversed: false });
  // Month-boundary crossing.
  assert.deepEqual(calculateNights("2026-08-30", "2026-09-02"), { nights: 3, reversed: false });
});

test("isStayType recognizes hotel/accommodation booking types", () => {
  assert.equal(isStayType("Hotels"), true);
  assert.equal(isStayType("hotel"), true);
  assert.equal(isStayType("Flights"), false);
  assert.equal(isStayType(null), false);
});

test("counts each selected employee once across multiple expense rows", () => {
  const expenses = ["employee-a", "employee-a", "employee-b", null, ""].map((travelerUserId) => ({ travelerUserId }));
  assert.equal(countTravelers(expenses), 2);
});

test("ticket quantities apply to flight and train bookings", () => {
  for (const type of ["Flight", "Flights", "Train", "Rail"]) assert.equal(isTicketType(type), true);
  assert.equal(isTicketType("Hotel"), false);
});

test("splits supplier totals exactly across travelers in the booking currency", () => {
  assert.deepEqual(splitTravelAmount("100", 3, "USD"), ["33.34", "33.33", "33.33"]);
  assert.deepEqual(splitTravelAmount("100", 3, "JPY"), ["34", "33", "33"]);
  assert.deepEqual(splitTravelAmount("0.012345", 2, "USD"), ["0.012345", "0"]);
  assert.deepEqual(splitTravelAmount("invalid", 2, "USD"), ["", ""]);
});

test("single-project finalization verifies both the project and the allocation total", () => {
  const booking = { ...completeBooking, singleProjectEntry: true };
  const expenses = [{ ...validExpense, projectId: "project-a" }];
  assert.deepEqual(evaluateFinalization(booking, expenses).blockers, []);
  const mismatched = [...expenses, { ...validExpense, projectId: "project-b" }];
  assert.deepEqual(evaluateFinalization(booking, mismatched).blockers.map(({ code }) => code), ["project", "allocation"]);
});

const completeBooking: RuleBooking = {
  bookingType: "Hotels", supplierName: "Booking.com", supplierReference: "BR-1",
  bookingDate: "2026-08-01", checkInDate: "2026-08-01", checkOutDate: "2026-08-03", amount: "200", currencyCode: "EUR",
  billType: "INTERNAL", approvedByName: "Priya Manager", hasApprovalDocument: true, paymentSource: "PLEO",
};
const validExpense: RuleExpense = { expenseType: "Hotels", currencyCode: "EUR", amountLocal: "200" };

test("evaluateFinalization passes a complete booking with only the approval document", () => {
  const result = evaluateFinalization(completeBooking, [validExpense]);
  assert.equal(result.blockers.length, 0);
  assert.equal(result.month, "AUG");
  assert.equal(result.nights, 2);
  // Unresolved rules are always explained.
  assert.ok(result.ruleDependencies.length >= 3);
});

test("evaluateFinalization blocks an empty draft with actionable field errors", () => {
  const result = evaluateFinalization(
    { bookingType: null, supplierName: null, supplierReference: null, bookingDate: null, checkInDate: null, checkOutDate: null, amount: null, currencyCode: null },
    [],
  );
  const codes = result.blockers.map((finding) => finding.code);
  assert.ok(codes.includes("bookingType"));
  assert.ok(codes.includes("supplierName"));
  assert.ok(codes.includes("bookingDate"));
  assert.ok(codes.includes("expenses"));
  assert.ok(codes.includes("billType"));
  assert.ok(codes.includes("approvedByName"));
  assert.ok(codes.includes("approvalDocument"));
  assert.ok(codes.includes("paymentSource"));
});

test("evaluateFinalization requires bill type, payment source, approver name, and approval PDF", () => {
  const codes = (booking: RuleBooking) => evaluateFinalization(booking, [validExpense]).blockers.map(({ code }) => code);
  assert.deepEqual(codes({ ...completeBooking, billType: "EXTERNAL" }), []);
  assert.deepEqual(codes({ ...completeBooking, billType: "OTHER" }), ["billType"]);
  assert.deepEqual(codes({ ...completeBooking, approvedByName: "   " }), ["approvedByName"]);
  assert.deepEqual(codes({ ...completeBooking, hasApprovalDocument: false }), ["approvalDocument"]);
  assert.deepEqual(codes({ ...completeBooking, paymentSource: "THIRD_PARTY" }), []);
  assert.deepEqual(codes({ ...completeBooking, paymentSource: null }), ["paymentSource"]);
});

test("evaluateFinalization blocks reversed stay dates and warns on same-day and unsupported currency", () => {
  const reversed = evaluateFinalization({ ...completeBooking, checkInDate: "2026-08-05", checkOutDate: "2026-08-02" }, [validExpense]);
  assert.ok(reversed.blockers.some((finding) => finding.code === "dates"));

  const sameDay = evaluateFinalization({ ...completeBooking, checkInDate: "2026-08-01", checkOutDate: "2026-08-01" }, [validExpense]);
  assert.ok(sameDay.warnings.some((finding) => finding.code === "sameDay"));

  const foreign = evaluateFinalization({ ...completeBooking, currencyCode: "AUD" }, [{ ...validExpense, currencyCode: "AUD" }]);
  assert.ok(foreign.warnings.some((finding) => finding.code === "currency"));
});

test("evaluateFinalization surfaces duplicate candidates as a warning, never a blocker", () => {
  const result = evaluateFinalization(completeBooking, [validExpense], 2);
  assert.ok(result.warnings.some((finding) => finding.code === "duplicates"));
  assert.equal(result.blockers.length, 0);
});
