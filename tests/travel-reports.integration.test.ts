import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import * as XLSX from "xlsx";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createOpaqueToken, hashToken } from "../src/lib/security";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured for travel report integration tests.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const baseUrl = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const suffix = randomBytes(5).toString("hex");
const userIds: string[] = [];
const projectIds: string[] = [];

after(async () => {
  if (userIds.length) {
    await db.travelBooking.deleteMany({ where: { createdById: { in: userIds } } });
    await db.notification.deleteMany({ where: { userId: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (projectIds.length) await db.paymentProject.deleteMany({ where: { id: { in: projectIds } } });
  await db.$disconnect();
});

async function createUser(permissionKeys: string[]) {
  const role = await db.role.findUniqueOrThrow({ where: { key: "REQUESTOR" } });
  const user = await db.user.create({ data: { fullName: `TR ${suffix}-${userIds.length}`, email: `tr-${suffix}-${userIds.length}@example.test`, activatedAt: new Date(), isActive: true } });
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

test("travel reports: booking vs expense grain, shared payment counted once, XLSX parity, scope, coverage", async () => {
  const finance = await createUser(["travel:access", "travel:draft", "travel:finance"]);
  const draftOnly = await createUser(["travel:access", "travel:draft"]);
  const noAccess = await createUser([]);
  const adminOnly = await createUser(["platform:admin"]);
  const orgReader = await createUser(["travel:read_all"]);
  const other = await createUser(["travel:access", "travel:draft", "travel:finance"]);
  const project = await db.paymentProject.create({ data: { name: `TR Project ${suffix}`, code: `TR-${suffix}` } });
  projectIds.push(project.id);

  // One booking, three traveler expenses (two converted, one missing conversion).
  const created = await api("/api/travel/bookings", finance.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) }).then((r) => r.json());
  const [e1, e2, e3] = [randomUUID(), randomUUID(), randomUUID()];
  await api(`/api/travel/bookings/${created.id}`, finance.cookie, {
    method: "PATCH",
    body: JSON.stringify({
      expectedVersion: created.version, bookingType: "Hotels", supplierName: "Booking.com", bookingDate: "2026-08-01",
      expenses: [
        { id: e1, projectId: project.id, expenseType: "Hotels", currencyCode: "EUR", amountLocal: "100", amountUsd: "110" },
        { id: e2, projectId: project.id, expenseType: "Flights", currencyCode: "EUR", amountLocal: "50", amountUsd: "55" },
        { id: e3, projectId: project.id, expenseType: "Hotels", currencyCode: "EUR", amountLocal: "40", amountUsd: "" }, // missing conversion
      ],
    }),
  });
  // One shared transaction covering two expenses.
  await api(`/api/travel/bookings/${created.id}/transactions`, finance.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID(), source: "Pleo", amount: "165", currencyCode: "EUR", allocations: [{ expenseId: e1, amount: "110", currencyCode: "EUR" }, { expenseId: e2, amount: "55", currencyCode: "EUR" }] }) });

  // 1. One booking counts once; expenses contribute to the expense total.
  const overview = await api("/api/travel/overview", finance.cookie).then((r) => r.json());
  assert.equal(overview.cards.totalBookings.value, 1);
  assert.equal(overview.cards.totalTravelExpenses.value, "165.00"); // 110 + 55; the missing one is excluded
  assert.deepEqual(overview.projectTotals, [
    { key: project.id, label: project.name, count: 3, totalUsd: "165.00", missingConversion: 1 },
  ]);
  assert.ok(overview.coverage.missingConversion >= 1); // 4. missing conversion visible, never zero-summed

  // 2. A shared payment counts once in transaction reporting.
  const payments = await api("/api/travel/reports/payments", finance.cookie).then((r) => r.json());
  assert.equal(payments.rows.length, 1);
  assert.equal(payments.totals.transactionCount, "1");

  // 3. On-screen JSON and XLSX match for the same filters.
  const monthlyJson = await api("/api/travel/reports/monthly", finance.cookie).then((r) => r.json());
  assert.equal(monthlyJson.totals.grandTotalUsd, "165.00");
  assert.equal(monthlyJson.rows[0].label, "AUG");
  const xlsxResponse = await api("/api/travel/reports/monthly?format=xlsx", finance.cookie);
  assert.equal(xlsxResponse.headers.get("content-type")?.includes("spreadsheetml"), true);
  const workbook = XLSX.read(new Uint8Array(await xlsxResponse.arrayBuffer()), { type: "array" });
  const aoa = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false });
  const flat = aoa.flat().map((cell) => String(cell));
  assert.ok(flat.includes("AUG"), "xlsx should contain the AUG row");
  assert.ok(flat.includes("165.00"), "xlsx should contain the same grand total as JSON");

  // 5. Scope and authorization.
  for (const account of [adminOnly, orgReader]) {
    assert.equal((await api("/api/travel/overview", account.cookie)).status, 200);
    assert.equal((await api("/api/travel/reports/monthly", account.cookie)).status, 200);
    assert.equal((await api("/api/travel/bookings", account.cookie)).status, 200);
    assert.equal((await api("/api/travel/bookings", account.cookie, { method: "POST", body: JSON.stringify({ clientRequestId: randomUUID() }) })).status, 403);
  }
  assert.equal((await api(`/api/travel/bookings/${created.id}`, adminOnly.cookie)).status, 404);
  assert.equal((await api(`/api/travel/bookings/${created.id}`, orgReader.cookie)).status, 200);
  assert.equal((await api("/api/travel/overview", noAccess.cookie)).status, 403);
  assert.equal((await api("/api/travel/reports/monthly", noAccess.cookie)).status, 403);
  assert.equal((await api("/api/travel/bookings/export", noAccess.cookie)).status, 403);
  assert.equal((await api("/api/travel/reports/monthly", draftOnly.cookie)).status, 200); // non-finance report allowed
  assert.equal((await api("/api/travel/reports/payments", draftOnly.cookie)).status, 403); // finance report blocked
  assert.equal((await api("/api/travel/reports/billing", draftOnly.cookie)).status, 403);
  // A different creator sees only their own (empty) scope.
  assert.equal((await api("/api/travel/overview", other.cookie).then((r) => r.json())).cards.totalBookings.value, 0);
  assert.equal((await api("/api/travel/reports/monthly", other.cookie).then((r) => r.json())).rows.length, 0);

  // All Bookings export returns a workbook with the expense row grain.
  const bookingsExport = await api("/api/travel/bookings/export", finance.cookie);
  assert.equal(bookingsExport.status, 200);
  assert.equal(bookingsExport.headers.get("content-type")?.includes("spreadsheetml"), true);
  const exportFlat = XLSX.utils.sheet_to_json<string[]>(XLSX.read(new Uint8Array(await bookingsExport.arrayBuffer()), { type: "array" }).Sheets.Report, { header: 1, raw: false }).flat().map(String);
  assert.ok(exportFlat.some((cell) => cell.includes("One row per traveler expense")), "export states its row grain");
});
