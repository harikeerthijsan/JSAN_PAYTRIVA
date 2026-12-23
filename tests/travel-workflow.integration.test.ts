import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { after, test } from "node:test";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createOpaqueToken, hashToken } from "../src/lib/security";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured for travel workflow integration tests.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const baseUrl = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const suffix = randomBytes(5).toString("hex");
const userIds: string[] = [];
const projectIds: string[] = [];

after(async () => {
  if (userIds.length) {
    const docs = await db.travelDocument.findMany({ where: { booking: { createdById: { in: userIds } } }, select: { storageKey: true } });
    await db.travelBooking.deleteMany({ where: { createdById: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    const directory = process.env.PAYTRIVA_UPLOAD_DIR ?? ".private-uploads";
    for (const { storageKey } of docs) { try { await unlink(`${directory}\\${storageKey}`); } catch { /* test cleanup only */ } }
  }
  if (projectIds.length) await db.paymentProject.deleteMany({ where: { id: { in: projectIds } } });
  await db.$disconnect();
});

async function createUser(permissionKeys: string[]) {
  const role = await db.role.findUniqueOrThrow({ where: { key: "REQUESTOR" } });
  const user = await db.user.create({ data: { fullName: `TW ${suffix}-${userIds.length}`, email: `tw-${suffix}-${userIds.length}@example.test`, activatedAt: new Date(), isActive: true } });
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
  const isForm = init?.body instanceof FormData;
  return fetch(`${baseUrl}${path}`, { ...init, headers: { ...(init?.headers ?? {}), Cookie: cookie, ...(init?.body && !isForm ? { "Content-Type": "application/json" } : {}) } });
}

const PDF = () => new Blob(["%PDF-1.7\ntravel evidence"], { type: "application/pdf" });

test("single-project hotel can be saved, reopened, and finalized with only the approval PDF", async () => {
  const owner = await createUser(["travel:access", "travel:draft"]);
  const travelers = [await createUser([]), await createUser([])];
  const project = await db.paymentProject.create({ data: { name: `Quick entry ${suffix}`, code: `TQ-${suffix}` } });
  projectIds.push(project.id);
  const created = await api("/api/travel/bookings", owner.cookie, {
    method: "POST", body: JSON.stringify({ clientRequestId: randomUUID(), singleProjectEntry: true }),
  });
  assert.equal(created.status, 201);
  const draft = await created.json();
  const saved = await api(`/api/travel/bookings/${draft.id}`, owner.cookie, {
    method: "PATCH",
    body: JSON.stringify({
      expectedVersion: draft.version, bookingType: "Hotel", supplierName: "QA Hotel",
      bookingDate: "2026-11-25", checkInDate: "2026-12-01", checkOutDate: "2026-12-03", roomCount: 1,
      amount: "100.01", currencyCode: "USD", billType: "EXTERNAL", approvedByName: "Client Sponsor", paymentSource: "THIRD_PARTY",
      expenses: travelers.map(({ user }, index) => ({
        id: randomUUID(), travelerUserId: user.id, projectId: project.id, expenseType: "Accommodation",
        currencyCode: "USD", amountLocal: index ? "50" : "50.01", amountUsd: index ? "50" : "50.01",
      })),
    }),
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  const approval = new FormData();
  approval.set("kind", "CLIENT_APPROVAL");
  approval.set("file", PDF(), "approval.pdf");
  assert.equal((await api(`/api/travel/bookings/${draft.id}/documents`, owner.cookie, { method: "POST", body: approval })).status, 201);
  const reopened = await api(`/api/travel/bookings/${draft.id}`, owner.cookie).then((response) => response.json());
  assert.equal(reopened.singleProjectEntry, true);
  assert.equal(reopened.billType, "EXTERNAL");
  assert.equal(reopened.approvedByName, "Client Sponsor");
  assert.equal(reopened.paymentSource, "THIRD_PARTY");
  assert.equal(reopened.nights, 2);
  assert.deepEqual(reopened.validation.blockers, []);
  const finalized = await api(`/api/travel/bookings/${draft.id}/finalize`, owner.cookie, {
    method: "POST", body: JSON.stringify({ expectedVersion: reopened.version }),
  });
  assert.equal(finalized.status, 200, await finalized.clone().text());
  const overview = await api("/api/travel/overview", owner.cookie).then((response) => response.json());
  assert.equal(overview.projectTotals[0].totalUsd, "100.01");
  assert.equal(overview.recentBookings[0].travelerCount, 2);
});

test("travel workflow: finalize, evidence, duplicates, copy, cancel, and scoped document access", async () => {
  const drafter = await createUser(["travel:access", "travel:draft"]);
  const other = await createUser(["travel:access", "travel:draft"]);
  const noAccess = await createUser([]);
  const project = await db.paymentProject.create({ data: { name: `TW Project ${suffix}`, code: `TWP-${suffix}` } });
  projectIds.push(project.id);

  const paymentsBefore = await db.paymentRequest.count({ where: { requestorId: { in: userIds } } });
  const confirmationsBefore = await db.paymentConfirmation.count();

  // Create a draft and complete the required fields with one traveler expense.
  const created = await api("/api/travel/bookings", drafter.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) }).then((r) => r.json());
  assert.ok(created.bookingNumber?.startsWith("TRV-"));
  const rowId = randomUUID();
  const completed = await api(`/api/travel/bookings/${created.id}`, drafter.cookie, {
    method: "PATCH",
    body: JSON.stringify({
      expectedVersion: created.version,
      bookingType: "Hotels", supplierName: "Booking.com", supplierReference: `BR-${suffix}`,
      bookingDate: "2026-08-01", checkInDate: "2026-08-01", checkOutDate: "2026-08-03",
      billType: "INTERNAL", approvedByName: "Travel Approver", paymentSource: "PLEO",
      expenses: [{ id: rowId, projectId: project.id, expenseType: "Hotels", currencyCode: "EUR", amountLocal: "200", amountUsd: "220", remarks: "" }],
    }),
  }).then((r) => r.json());
  assert.equal(completed.month, "AUG");
  assert.equal(completed.nights, 2);

  const ready = await api(`/api/travel/bookings/${created.id}`, drafter.cookie).then((r) => r.json());
  assert.deepEqual(ready.validation.blockers.map(({ code }: { code: string }) => code), ["approvalDocument"]);

  // 5. Evidence upload authorization.
  const buildUpload = () => { const f = new FormData(); f.set("kind", "INVOICE"); f.set("file", PDF(), "invoice.pdf"); return f; };
  assert.equal((await api(`/api/travel/bookings/${created.id}/documents`, noAccess.cookie, { method: "POST", body: buildUpload() })).status, 403);
  assert.equal((await api(`/api/travel/bookings/${created.id}/documents`, other.cookie, { method: "POST", body: buildUpload() })).status, 404);
  const uploaded = await api(`/api/travel/bookings/${created.id}/documents`, drafter.cookie, { method: "POST", body: buildUpload() });
  assert.equal(uploaded.status, 201);
  const document = await uploaded.json();
  assert.equal(document.storageKey, undefined); // storage keys never exposed
  const approvalUpload = new FormData();
  approvalUpload.set("kind", "INTERNAL_APPROVAL");
  approvalUpload.set("file", PDF(), "approval.pdf");
  approvalUpload.set("expenseId", rowId);
  assert.equal((await api(`/api/travel/bookings/${created.id}/documents`, drafter.cookie, { method: "POST", body: approvalUpload })).status, 400);
  approvalUpload.delete("expenseId");
  assert.equal((await api(`/api/travel/bookings/${created.id}/documents`, drafter.cookie, { method: "POST", body: approvalUpload })).status, 201);

  // 1. Finalize succeeds once requirements are met.
  const finalizeResponse = await api(`/api/travel/bookings/${created.id}/finalize`, drafter.cookie, { method: "POST", body: JSON.stringify({ expectedVersion: completed.version }) });
  assert.equal(finalizeResponse.status, 200, await finalizeResponse.clone().text());
  const finalized = await finalizeResponse.json();
  assert.equal(finalized.status, "FINALIZED");
  assert.ok(finalized.ruleDependencies.length >= 3);

  // 2. A stale finalize/cancel is rejected without changing state.
  assert.equal((await api(`/api/travel/bookings/${created.id}/finalize`, drafter.cookie, { method: "POST", body: JSON.stringify({ expectedVersion: completed.version }) })).status, 409);

  // 5. Document access is creator-scoped and never infers presence to others.
  assert.equal((await api(`/api/travel/documents/${document.id}`, drafter.cookie)).status, 200);
  assert.equal((await api(`/api/travel/documents/${document.id}`, other.cookie)).status, 404);
  assert.equal((await api(`/api/travel/documents/${document.id}`, noAccess.cookie)).status, 404);

  // 3. Duplicate review: a second booking sharing supplier+reference+type+date is a candidate,
  // scoped to the caller. Another user cannot query this booking's duplicates.
  const second = await api("/api/travel/bookings", drafter.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) }).then((r) => r.json());
  await api(`/api/travel/bookings/${second.id}`, drafter.cookie, { method: "PATCH", body: JSON.stringify({ expectedVersion: second.version, bookingType: "Hotels", supplierName: "Booking.com", supplierReference: `BR-${suffix}`, bookingDate: "2026-08-01", expenses: [{ id: randomUUID(), expenseType: "Hotels", currencyCode: "EUR", amountLocal: "200" }] }) });
  const dupes = await api(`/api/travel/bookings/${created.id}/duplicates`, drafter.cookie).then((r) => r.json());
  assert.ok(dupes.count >= 1);
  assert.ok(dupes.supplierCandidates.some((c: { id: string }) => c.id === second.id));
  assert.equal((await api(`/api/travel/bookings/${created.id}/duplicates`, other.cookie)).status, 404);

  const secondDraft = await api(`/api/travel/bookings/${second.id}`, drafter.cookie).then((r) => r.json());
  // Without bill type, approver, and approval PDF the booking cannot be finalized.
  const withoutApproval = await api(`/api/travel/bookings/${second.id}/finalize`, drafter.cookie, {
    method: "POST", body: JSON.stringify({ expectedVersion: secondDraft.version }),
  });
  assert.equal(withoutApproval.status, 422, await withoutApproval.clone().text());
  const blockedCodes = (await withoutApproval.json()).blockers.map(({ code }: { code: string }) => code);
  for (const code of ["billType", "paymentSource", "approvedByName", "approvalDocument"]) assert.ok(blockedCodes.includes(code), code);

  // 4. Copy creates an independent draft with controlled fields cleared.
  const copied = await api(`/api/travel/bookings/${created.id}/copy`, drafter.cookie, { method: "POST", body: "{}" }).then((r) => r.json());
  assert.notEqual(copied.id, created.id);
  assert.notEqual(copied.bookingNumber, finalized.bookingNumber);
  assert.equal(copied.status, "DRAFT");
  assert.equal(copied.supplierReference, null);
  assert.equal(copied.bookingDate, null);
  assert.equal(copied.supplierName, "Booking.com"); // reusable field retained
  assert.equal(copied.documents.length, 0); // documents not copied
  assert.equal(copied.billType, "INTERNAL"); // bill type retained
  assert.equal(copied.approvedByName, null); // approval must be given again
  assert.equal(copied.paymentSource, "PLEO"); // payment source retained
  assert.equal(copied.expenses.length, 1);
  assert.equal(copied.expenses[0].projectId, project.id); // project selection retained
  assert.equal(copied.expenses[0].amountLocal, null); // amounts cleared for reconfirmation

  // 4. Cancellation requires a reason, is audited, and retains evidence.
  assert.equal((await api(`/api/travel/bookings/${created.id}/cancel`, drafter.cookie, { method: "POST", body: JSON.stringify({ expectedVersion: finalized.version, reason: "" }) })).status, 400);
  const cancelResponse = await api(`/api/travel/bookings/${created.id}/cancel`, drafter.cookie, { method: "POST", body: JSON.stringify({ expectedVersion: finalized.version, reason: "Supplier closed the reservation." }) });
  assert.equal(cancelResponse.status, 200);
  const canceled = await cancelResponse.json();
  assert.equal(canceled.status, "CANCELLED");
  assert.equal(canceled.cancelReason, "Supplier closed the reservation.");
  assert.equal(canceled.documents.length, 2); // evidence (invoice + approval) retained
  const auditRow = await db.auditLog.findFirst({ where: { action: "TRAVEL_BOOKING_CANCELLED", entityId: created.id } });
  assert.ok(auditRow && auditRow.actorId === drafter.user.id);

  // 6. No payment request, AP state change, refund, or credit resulted from any action.
  assert.equal(await db.paymentRequest.count({ where: { requestorId: { in: userIds } } }), paymentsBefore);
  assert.equal(await db.paymentConfirmation.count(), confirmationsBefore);
});
