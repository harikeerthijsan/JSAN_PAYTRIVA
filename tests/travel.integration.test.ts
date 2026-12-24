import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createOpaqueToken, hashToken } from "../src/lib/security";
import { assertRedirects } from "./redirects";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured for travel integration tests.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const baseUrl = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const suffix = randomBytes(5).toString("hex");
const userIds: string[] = [];
const projectIds: string[] = [];

after(async () => {
  if (userIds.length) {
    await db.travelBooking.deleteMany({ where: { createdById: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (projectIds.length) await db.paymentProject.deleteMany({ where: { id: { in: projectIds } } });
  await db.$disconnect();
});

async function createUser(roleKey: string, permissionKeys: string[] = []) {
  const role = await db.role.findUniqueOrThrow({ where: { key: roleKey } });
  const user = await db.user.create({
    data: {
      fullName: `Travel ${roleKey} ${suffix}-${userIds.length}`,
      email: `travel-${roleKey.toLowerCase()}-${suffix}-${userIds.length}@example.test`,
      activatedAt: new Date(),
      isActive: true,
    },
  });
  userIds.push(user.id);
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  if (permissionKeys.length) {
    const permissions = await db.permission.findMany({ where: { key: { in: permissionKeys } } });
    await db.userPermission.createMany({ data: permissions.map(({ id }) => ({ userId: user.id, permissionId: id })) });
  }
  const token = createOpaqueToken();
  await db.authSession.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60 * 60 * 1000) } });
  return { user, cookie: `paytriva_session=${token}` };
}

async function api(path: string, cookie: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Cookie: cookie, ...(init?.body ? { "Content-Type": "application/json" } : {}) },
  });
}

test("travel foundation enforces access, scope, idempotency, optimistic concurrency, and payment isolation", async () => {
  const drafter = await createUser("REQUESTOR", ["travel:access", "travel:draft"]);
  const other = await createUser("REQUESTOR", ["travel:access", "travel:draft"]);
  const noAccess = await createUser("REQUESTOR");

  const activeProject = await db.paymentProject.create({ data: { name: `Travel Project ${suffix}`, code: `TP-${suffix}` } });
  const inactiveProject = await db.paymentProject.create({ data: { name: `Travel Inactive ${suffix}`, code: `TPX-${suffix}`, isActive: false } });
  projectIds.push(activeProject.id, inactiveProject.id);

  // 1. Unauthorized access is refused at the API and the page.
  assert.equal((await fetch(`${baseUrl}/api/travel/bookings`)).status, 401);
  assert.equal((await api("/api/travel/bookings", noAccess.cookie)).status, 403);
  assert.equal((await api("/api/travel/lookups?kind=employee", noAccess.cookie)).status, 403);
  assert.equal((await api("/api/travel/bookings", noAccess.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) })).status, 403);
  await assertRedirects(await fetch(`${baseUrl}/travel/overview`, { headers: { Cookie: noAccess.cookie }, redirect: "manual" }), "/dashboard");
  assert.equal((await fetch(`${baseUrl}/travel/bookings`, { headers: { Cookie: drafter.cookie } })).status, 200);

  // Baseline payment counts: travel must never create payment-side records.
  const paymentsBefore = await db.paymentRequest.count({ where: { requestorId: { in: userIds } } });
  const confirmationsBefore = await db.paymentConfirmation.count();

  // 2. Create a supplier draft and add two traveler expense rows; a reload keeps both rows.
  const requestId = randomUUID();
  const createResponse = await api("/api/travel/bookings", drafter.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: requestId, supplierName: `Supplier ${suffix}` }) });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  assert.equal(created.version, 1);
  assert.equal(created.status, "DRAFT");

  const rowA = randomUUID();
  const rowB = randomUUID();
  const addRows = await api(`/api/travel/bookings/${created.id}`, drafter.cookie, {
    method: "PATCH",
    body: JSON.stringify({
      expectedVersion: 1,
      supplierReference: "REF-1",
      expenses: [
        { id: rowA, travelerUserId: drafter.user.id, projectId: activeProject.id, expenseType: "Hotels", currencyCode: "eur", amountLocal: "100.50", amountUsd: "110.00", remarks: "" },
        { id: rowB, expenseType: "Flights", currencyCode: "USD", amountLocal: "", amountUsd: "250", remarks: "second traveler" },
      ],
    }),
  });
  assert.equal(addRows.status, 200);
  const afterAdd = await addRows.json();
  assert.equal(afterAdd.version, 2);
  assert.equal(afterAdd.expenses.length, 2);
  // Server resolved and snapshotted the traveler and project, and normalized the currency code.
  const resolvedRow = afterAdd.expenses.find((row: { id: string }) => row.id === rowA);
  assert.equal(resolvedRow.travelerName, drafter.user.fullName);
  assert.equal(resolvedRow.projectCode, `TP-${suffix}`);
  assert.equal(resolvedRow.currencyCode, "EUR");

  const reload = await api(`/api/travel/bookings/${created.id}`, drafter.cookie).then((response) => response.json());
  assert.equal(reload.expenses.length, 2);
  assert.equal(reload.version, 2);

  // 3a. Replaying the same create request returns the same draft (idempotent), not a duplicate.
  const replay = await api("/api/travel/bookings", drafter.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: requestId, supplierName: "ignored" }) });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, created.id);
  assert.equal(await db.travelBooking.count({ where: { createdById: drafter.user.id, clientRequestId: requestId } }), 1);

  // 3b. A stale update (wrong expected version) returns 409 and leaves all rows unchanged.
  const stale = await api(`/api/travel/bookings/${created.id}`, drafter.cookie, {
    method: "PATCH",
    body: JSON.stringify({ expectedVersion: 1, supplierName: "stale write", expenses: [] }),
  });
  assert.equal(stale.status, 409);
  const afterStale = await api(`/api/travel/bookings/${created.id}`, drafter.cookie).then((response) => response.json());
  assert.equal(afterStale.expenses.length, 2);
  assert.equal(afterStale.version, 2);
  assert.notEqual(afterStale.supplierName, "stale write");

  // 4. Scope: another user cannot read or modify the draft, nor retrieve its expenses.
  assert.equal((await api(`/api/travel/bookings/${created.id}`, other.cookie)).status, 404);
  assert.equal((await api(`/api/travel/bookings/${created.id}`, other.cookie, { method: "PATCH", body: JSON.stringify({ expectedVersion: 2, expenses: [] }) })).status, 404);

  // 4b. A row that belongs to another booking cannot be moved onto a different booking.
  const secondCreate = await api("/api/travel/bookings", drafter.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) });
  const second = await secondCreate.json();
  const crossBooking = await api(`/api/travel/bookings/${second.id}`, drafter.cookie, {
    method: "PATCH",
    body: JSON.stringify({ expectedVersion: 1, expenses: [{ id: rowA, expenseType: "Hijacked" }] }),
  });
  assert.equal(crossBooking.status, 400);
  // The original booking still owns the row unchanged.
  const originalStillOwns = await api(`/api/travel/bookings/${created.id}`, drafter.cookie).then((response) => response.json());
  assert.equal(originalStillOwns.expenses.some((row: { id: string; expenseType: string }) => row.id === rowA && row.expenseType === "Hotels"), true);

  // 5. Lookups return only active records and safe fields.
  const projectLookup = await api(`/api/travel/lookups?kind=project&q=Travel`, drafter.cookie).then((response) => response.json());
  assert.equal(projectLookup.items.some((item: { id: string }) => item.id === activeProject.id), true);
  assert.equal(projectLookup.items.some((item: { id: string }) => item.id === inactiveProject.id), false);
  const employeeLookup = await api(`/api/travel/lookups?kind=employee&q=${encodeURIComponent(suffix)}`, drafter.cookie).then((response) => response.json());
  assert.ok(employeeLookup.items.length >= 1);
  assert.deepEqual(Object.keys(employeeLookup.items[0]).sort(), ["email", "fullName", "id"]);

  // 6. No payment request, confirmation, or external transaction was created by any of the above.
  assert.equal(await db.paymentRequest.count({ where: { requestorId: { in: userIds } } }), paymentsBefore);
  assert.equal(await db.paymentConfirmation.count(), confirmationsBefore);
});
