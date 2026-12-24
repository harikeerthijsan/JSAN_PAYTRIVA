import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createOpaqueToken, hashToken } from "../src/lib/security";
import { generateTravelReminders } from "../src/lib/travel-reminders";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured for travel finance integration tests.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const baseUrl = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const suffix = randomBytes(5).toString("hex");
const userIds: string[] = [];
const projectIds: string[] = [];
const paymentRequestIds: string[] = [];

after(async () => {
  if (paymentRequestIds.length) {
    await db.travelPaymentTransaction.deleteMany({ where: { paymentConfirmationId: { not: null }, booking: { createdById: { in: userIds } } } });
    await db.paymentConfirmation.deleteMany({ where: { requestId: { in: paymentRequestIds } } });
    await db.paymentDocument.deleteMany({ where: { requestId: { in: paymentRequestIds } } });
    await db.paymentRequest.deleteMany({ where: { id: { in: paymentRequestIds } } });
  }
  if (userIds.length) {
    await db.travelBooking.deleteMany({ where: { createdById: { in: userIds } } });
    await db.notification.deleteMany({ where: { userId: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.paymentDocument.deleteMany({ where: { ownerId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (projectIds.length) await db.paymentProject.deleteMany({ where: { id: { in: projectIds } } });
  await db.currencyExchangeRate.deleteMany({ where: { source: `tf-${suffix}` } });
  await db.$disconnect();
});

async function createUser(permissionKeys: string[]) {
  const role = await db.role.findUniqueOrThrow({ where: { key: "REQUESTOR" } });
  const user = await db.user.create({ data: { fullName: `TF ${suffix}-${userIds.length}`, email: `tf-${suffix}-${userIds.length}@example.test`, activatedAt: new Date(), isActive: true } });
  userIds.push(user.id);
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  if (permissionKeys.length) {
    const permissions = await db.permission.findMany({ where: { key: { in: permissionKeys } } });
    await db.userPermission.createMany({ data: permissions.map(({ id }) => ({ userId: user.id, permissionId: id })) });
  }
  const token = createOpaqueToken();
  await db.authSession.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
  return { user, cookie: `paytriva_session=${token}` };
}

async function api(path: string, cookie: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, { ...init, headers: { ...(init?.headers ?? {}), Cookie: cookie, ...(init?.body ? { "Content-Type": "application/json" } : {}) } });
}

async function makeBookingWithExpenses(cookie: string, count: number, currencyCode = "EUR") {
  const created = await api("/api/travel/bookings", cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) }).then((r) => r.json());
  const expenses = Array.from({ length: count }, () => ({ id: randomUUID(), expenseType: "Hotels", currencyCode, amountLocal: "100", amountUsd: "", remarks: "" }));
  const updated = await api(`/api/travel/bookings/${created.id}`, cookie, {
    method: "PATCH",
    body: JSON.stringify({ expectedVersion: created.version, bookingType: "Hotels", supplierName: "Booking.com", bookingDate: "2026-08-01", expenses }),
  }).then((r) => r.json());
  return { id: created.id, expenses: updated.expenses as Array<{ id: string }> };
}

test("travel finance: transactions, allocations, FX snapshots, independence, scope, and AP isolation", async () => {
  const finance = await createUser(["travel:access", "travel:draft", "travel:finance"]);
  const draftOnly = await createUser(["travel:access", "travel:draft"]);
  const other = await createUser(["travel:access", "travel:draft", "travel:finance"]);
  const project = await db.paymentProject.create({ data: { name: `TF Project ${suffix}`, code: `TF-${suffix}` } });
  projectIds.push(project.id);
  await db.currencyExchangeRate.create({ data: { currencyCode: "EUR", usdPerUnit: "1.100000000000", source: `tf-${suffix}`, effectiveAt: new Date("2026-08-01T00:00:00.000Z") } });

  const paymentsBefore = await db.paymentRequest.count();
  const confirmationsBefore = await db.paymentConfirmation.count();

  // ---- 1. One transaction covering multiple expenses; cannot overallocate concurrently. ----
  const booking = await makeBookingWithExpenses(finance.cookie, 2);
  const [exp1, exp2] = booking.expenses;
  const txn = await api(`/api/travel/bookings/${booking.id}/transactions`, finance.cookie, {
    method: "POST",
    body: JSON.stringify({ clientRequestId: randomUUID(), source: "Pleo", amount: "300", currencyCode: "EUR", externalId: "PLEO-SHARED-1", allocations: [{ expenseId: exp1.id, amount: "100", currencyCode: "EUR" }, { expenseId: exp2.id, amount: "150", currencyCode: "EUR" }] }),
  }).then((r) => r.json());
  assert.equal(txn.allocatedTotal, "250");
  assert.equal(txn.available, "50");
  assert.equal(txn.allocations.length, 2);

  // Concurrent over-allocation attempts: at most one can succeed.
  const racers = await Promise.all([0, 1].map(() => api(`/api/travel/bookings/${booking.id}/transactions/${txn.id}/allocations`, finance.cookie, { method: "POST", body: JSON.stringify({ expenseId: exp1.id, amount: "40", currencyCode: "EUR" }) })));
  const statuses = racers.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1, `exactly one allocation should win, got ${statuses}`);
  const afterRace = await api(`/api/travel/bookings/${booking.id}`, finance.cookie).then((r) => r.json());
  const raceTxn = afterRace.finance.transactions.find((t: { id: string }) => t.id === txn.id);
  assert.ok(Number(raceTxn.allocatedTotal) <= 300);
  assert.equal(afterRace.finance.transactions.length, 1); // appears once

  // Cross-currency allocation is blocked.
  const crossCurrency = await api(`/api/travel/bookings/${booking.id}/transactions/${txn.id}/allocations`, finance.cookie, { method: "POST", body: JSON.stringify({ expenseId: exp2.id, amount: "10", currencyCode: "USD" }) });
  assert.equal(crossCurrency.status, 422);

  // ---- 4. FX snapshot is retained after master rates change; unsupported/missing rates fail. ----
  const fx = await api(`/api/travel/bookings/${booking.id}/expenses/${exp1.id}/fx`, finance.cookie, { method: "POST", body: JSON.stringify({ effectiveDate: "2026-08-01" }) });
  assert.equal(fx.status, 200);
  const fxBody = await fx.json();
  assert.equal(fxBody.amountUsd, "110"); // 100 EUR * 1.1
  assert.equal(fxBody.amountEur, "100");
  // Change the master EUR rate; the stored snapshot must not move.
  await db.currencyExchangeRate.create({ data: { currencyCode: "EUR", usdPerUnit: "1.500000000000", source: `tf-${suffix}`, effectiveAt: new Date("2026-08-15T00:00:00.000Z") } });
  const afterRate = await api(`/api/travel/bookings/${booking.id}`, finance.cookie).then((r) => r.json());
  assert.equal(afterRate.finance.expenses.find((e: { id: string }) => e.id === exp1.id).amountUsd, "110");
  // Unsupported currency and missing rate produce explicit feedback.
  // Missing rate: a supported currency at a date before any configured or published rate.
  const earlyBooking = await makeBookingWithExpenses(finance.cookie, 1, "EUR");
  const missingRate = await api(`/api/travel/bookings/${earlyBooking.id}/expenses/${earlyBooking.expenses[0].id}/fx`, finance.cookie, { method: "POST", body: JSON.stringify({ effectiveDate: "1900-01-01" }) });
  assert.equal(missingRate.status, 422);
  assert.match((await missingRate.json()).blocker.message, /rate|effective/i);
  const audBooking = await makeBookingWithExpenses(finance.cookie, 1, "AUD");
  const unsupported = await api(`/api/travel/bookings/${audBooking.id}/expenses/${audBooking.expenses[0].id}/fx`, finance.cookie, { method: "POST", body: "{}" });
  assert.equal(unsupported.status, 422);
  assert.match((await unsupported.json()).blocker.message, /DR-F2/);

  // ---- 3. Billing, refunds, and credit shells are independent. ----
  await api(`/api/travel/bookings/${booking.id}/expenses/${exp1.id}/billing`, finance.cookie, { method: "POST", body: JSON.stringify({ status: "BILLED" }) }).then((r) => assert.equal(r.status, 200));
  // Recording another allocation (a charge) does not change billing.
  const billingCheck = await api(`/api/travel/bookings/${booking.id}`, finance.cookie).then((r) => r.json());
  assert.equal(billingCheck.finance.expenses.find((e: { id: string }) => e.id === exp1.id).billingStatus, "BILLED");
  assert.equal(billingCheck.finance.expenses.find((e: { id: string }) => e.id === exp2.id).billingStatus, "NOT_BILLED");
  // Partial then full refund receipt.
  const refund = await api(`/api/travel/bookings/${booking.id}/expenses/${exp1.id}/refunds`, finance.cookie, { method: "POST", body: JSON.stringify({ expectedAmount: "100", currencyCode: "EUR" }) }).then((r) => r.json());
  const partial = await api(`/api/travel/bookings/${booking.id}/refunds/${refund.id}/receipts`, finance.cookie, { method: "POST", body: JSON.stringify({ amount: "40", currencyCode: "EUR" }) }).then((r) => r.json());
  assert.equal(partial.status, "PARTIALLY_RECEIVED");
  const full = await api(`/api/travel/bookings/${booking.id}/refunds/${refund.id}/receipts`, finance.cookie, { method: "POST", body: JSON.stringify({ amount: "60", currencyCode: "EUR" }) }).then((r) => r.json());
  assert.equal(full.status, "RECEIVED");
  assert.equal(full.receivedTotal, "100");
  // Credit shell issuance and usage, capped at the issued amount.
  const shell = await api(`/api/travel/bookings/${booking.id}/expenses/${exp2.id}/credit-shells`, finance.cookie, { method: "POST", body: JSON.stringify({ amount: "50", currencyCode: "EUR", supplierReference: "CS-1" }) }).then((r) => r.json());
  assert.equal((await api(`/api/travel/bookings/${booking.id}/credit-shells/${shell.id}/usages`, finance.cookie, { method: "POST", body: JSON.stringify({ amount: "20", currencyCode: "EUR" }) }).then((r) => r.json())).status, "PARTIALLY_USED");
  assert.equal((await api(`/api/travel/bookings/${booking.id}/credit-shells/${shell.id}/usages`, finance.cookie, { method: "POST", body: JSON.stringify({ amount: "40", currencyCode: "EUR" }) })).status, 422); // exceeds balance

  // ---- 5. Scope: non-finance and out-of-scope users cannot reach restricted detail/actions. ----
  const draftView = await api(`/api/travel/bookings/${booking.id}`, finance.cookie); // sanity: finance sees it
  assert.equal(draftView.status, 200);
  assert.equal((await api(`/api/travel/bookings/${booking.id}`, draftOnly.cookie)).status, 404); // not the creator
  // A finance-capable but different creator cannot touch this booking's finances.
  assert.equal((await api(`/api/travel/bookings/${booking.id}/transactions`, other.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID(), source: "x", amount: "1", currencyCode: "EUR" }) })).status, 404);
  // The booking's own creator but WITHOUT finance cannot use finance endpoints or see finance detail.
  const noFinanceBooking = await makeBookingWithExpenses(draftOnly.cookie, 1);
  const noFinanceDetail = await api(`/api/travel/bookings/${noFinanceBooking.id}`, draftOnly.cookie).then((r) => r.json());
  assert.equal(noFinanceDetail.finance, null);
  assert.equal(noFinanceDetail.canFinance, false);
  assert.equal((await api(`/api/travel/bookings/${noFinanceBooking.id}/transactions`, draftOnly.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID(), source: "x", amount: "1", currencyCode: "EUR" }) })).status, 403);
  assert.equal((await api(`/api/travel/bookings/${noFinanceBooking.id}/expenses/${noFinanceBooking.expenses[0].id}/billing`, draftOnly.cookie, { method: "POST", body: JSON.stringify({ status: "BILLED" }) })).status, 403);

  // ---- 2 + link + reconciliation discrepancy: link a PAYTRIVA confirmation, keep AP intact. ----
  const usdCurrency = await db.paymentCurrency.findFirst({ where: { code: "USD" } });
  if (usdCurrency) {
    const pr = await db.paymentRequest.create({ data: { transactionId: `PTR-TF-${suffix}`, requestorId: finance.user.id, status: "PAID", currencyCode: "USD" } });
    paymentRequestIds.push(pr.id);
    const proof = await db.paymentDocument.create({ data: { requestId: pr.id, ownerId: finance.user.id, kind: "PAYMENT_PROOF", filename: "p.png", storageKey: `tf-${suffix}-proof`, mimeType: "image/png", sizeBytes: 8 } });
    const confirmation = await db.paymentConfirmation.create({ data: { requestId: pr.id, amountPaid: "200", currencyCode: "USD", amountPaidUsd: "200", exchangeRate: "1", exchangeRateSource: "USD base currency", actualPaymentDate: new Date("2026-08-02T00:00:00.000Z"), paymentReference: `REF-TF-${suffix}`, paymentMethod: "Bank", paymentAccount: "ACCT-SECRET", proofDocumentId: proof.id, processedById: finance.user.id } });
    const linkBooking = await makeBookingWithExpenses(finance.cookie, 1, "USD");
    const linked = await api(`/api/travel/bookings/${linkBooking.id}/transactions`, finance.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID(), source: "PAYTRIVA", amount: "999", currencyCode: "USD", paymentConfirmationId: confirmation.id }) }).then((r) => r.json());
    assert.equal(linked.linkedConfirmation.amount, "200"); // authoritative, not the 999 sent
    assert.equal(linked.linkedConfirmation.paymentAccount, null); // masked without payments:read_payment_account
    assert.equal(linked.reconciliationDiscrepancy, null);
    // Simulate a later AP correction that changes the confirmation amount.
    await db.paymentConfirmation.update({ where: { id: confirmation.id }, data: { amountPaid: "250", amountPaidUsd: "250" } });
    const afterCorrection = await api(`/api/travel/bookings/${linkBooking.id}`, finance.cookie).then((r) => r.json());
    const linkedTxn = afterCorrection.finance.transactions[0];
    assert.ok(linkedTxn.reconciliationDiscrepancy, "a reconciliation discrepancy should surface after the AP correction");
    // AP request status is unchanged by travel linking.
    assert.equal((await db.paymentRequest.findUniqueOrThrow({ where: { id: pr.id } })).status, "PAID");
  }

  // No payment requests or confirmations were created by the travel actions themselves.
  const travelOnlyPayments = await db.paymentRequest.count({ where: { requestorId: { in: userIds }, transactionId: { not: `PTR-TF-${suffix}` } } });
  assert.equal(travelOnlyPayments, 0);
  assert.equal(await db.paymentConfirmation.count(), confirmationsBefore + (usdCurrency ? 1 : 0));
  assert.equal(await db.paymentRequest.count(), paymentsBefore + (usdCurrency ? 1 : 0));
});

test("travel reminders: dedup across runs, skip resolved items and recipients who lose access", async () => {
  const owner = await createUser(["travel:access", "travel:draft", "travel:finance"]);
  const losing = await createUser(["travel:access", "travel:draft"]);

  // Owner: a booking with a legacy pending approval, missing invoice, and an outstanding refund.
  // Only the missing invoice reminds: billing and refund reminders were removed with the Finance panel.
  const booking = await makeBookingWithExpenses(owner.cookie, 1);
  await db.travelApproval.create({ data: { bookingId: booking.id, kind: "INTERNAL", decision: "PENDING" } });
  const refund = await api(`/api/travel/bookings/${booking.id}/expenses/${booking.expenses[0].id}/refunds`, owner.cookie, { method: "POST", body: JSON.stringify({ expectedAmount: "100", currencyCode: "EUR" }) }).then((r) => r.json());

  const day1 = new Date("2026-09-01T10:00:00.000Z");
  await generateTravelReminders(day1);
  const countOwner = () => db.notification.count({ where: { userId: owner.user.id, category: "travel_reminders" } });
  const afterFirst = await countOwner();
  assert.equal(afterFirst, 1);
  // Repeated run on the same day must not duplicate.
  await generateTravelReminders(day1);
  assert.equal(await countOwner(), afterFirst);

  // Resolve every condition, then run on a later day: resolved items produce no new reminders.
  await api(`/api/travel/bookings/${booking.id}/refunds/${refund.id}/receipts`, owner.cookie, { method: "POST", body: JSON.stringify({ amount: "100", currencyCode: "EUR" }) });
  const invoice = new FormData();
  invoice.set("kind", "INVOICE");
  invoice.set("file", new Blob(["%PDF-1.7\ninvoice"], { type: "application/pdf" }), "invoice.pdf");
  await fetch(`${baseUrl}/api/travel/bookings/${booking.id}/documents`, { method: "POST", headers: { Cookie: owner.cookie }, body: invoice });
  const day2 = new Date("2026-09-02T10:00:00.000Z");
  await generateTravelReminders(day2);
  assert.equal(await countOwner(), afterFirst, "resolved items must not generate new reminders");

  // Recipient who loses access is skipped.
  const losingBooking = await makeBookingWithExpenses(losing.cookie, 1); // missing invoice -> would remind
  const dayA = new Date("2026-09-03T10:00:00.000Z");
  await generateTravelReminders(dayA);
  const losingCount = () => db.notification.count({ where: { userId: losing.user.id, category: "travel_reminders" } });
  const losingAfter = await losingCount();
  assert.ok(losingAfter >= 1);
  await db.userPermission.deleteMany({ where: { userId: losing.user.id } }); // revoke travel access
  const dayB = new Date("2026-09-04T10:00:00.000Z");
  await generateTravelReminders(dayB);
  assert.equal(await losingCount(), losingAfter, "a recipient who lost access must be skipped");
  void losingBooking;
});
