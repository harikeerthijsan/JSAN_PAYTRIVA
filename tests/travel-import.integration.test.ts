import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import * as XLSX from "xlsx";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createOpaqueToken, hashToken } from "../src/lib/security";
import { parseImportWorkbook, checksumOf, buildTemplateWorkbook, TEMPLATE_COLUMNS } from "../src/lib/travel-import";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be configured for travel import integration tests.");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
const baseUrl = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const suffix = randomBytes(5).toString("hex");
const userIds: string[] = [];
const projectIds: string[] = [];

after(async () => {
  if (userIds.length) {
    await db.travelBooking.deleteMany({ where: { createdById: { in: userIds } } });
    await db.travelImportBatch.deleteMany({ where: { createdById: { in: userIds } } });
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (projectIds.length) await db.paymentProject.deleteMany({ where: { id: { in: projectIds } } });
  await db.$disconnect();
});

async function createUser(permissionKeys: string[]) {
  const role = await db.role.findUniqueOrThrow({ where: { key: "REQUESTOR" } });
  const user = await db.user.create({ data: { fullName: `TI ${suffix}-${userIds.length}`, email: `ti-${suffix}-${userIds.length}@example.test`, activatedAt: new Date(), isActive: true } });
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
  return fetch(`${baseUrl}${path}`, { ...init, headers: { ...(init?.headers ?? {}), Cookie: cookie, ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}) } });
}

const H = TEMPLATE_COLUMNS.map((c) => c.header);
// Build a workbook (Bookings sheet) from objects keyed by column header.
function buildWorkbook(rows: Array<Record<string, string | number>>): Buffer {
  const aoa = [H, ...rows.map((row) => H.map((header) => row[header] ?? ""))];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Bookings");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
function uploadForm(buffer: Buffer): FormData {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "import.xlsx");
  return form;
}

test("import parser: template round-trips, dates/identifiers, shared references, timezone safety", () => {
  const template = buildTemplateWorkbook();
  const parsedTemplate = parseImportWorkbook(new Uint8Array(template), "chk", true);
  assert.equal(parsedTemplate.ok, true);
  if (parsedTemplate.ok) {
    // The two example rows share a Reservation Group -> same group key (one supplier booking).
    assert.equal(parsedTemplate.rows.length, 2);
    assert.equal(parsedTemplate.rows[0].groupKey, parsedTemplate.rows[1].groupKey);
    assert.equal(parsedTemplate.rows[0].normalized.bookingDate, "2026-08-01");
  }

  // Timezone safety + identifiers + ambiguous dates + unsupported currency + shared reference.
  const buffer = buildWorkbook([
    { "Reservation Group": "", "Booking Type": "Hotels", "Supplier Name": "Acme", "Supplier Reference": "0045", "Booking Date": "2026-11-03", "Expense Type": "Hotels", "Currency": "EUR", "Amount (Local)": "100", "Traveler Name": "A" },
    { "Booking Type": "Hotels", "Supplier Name": "Acme", "Supplier Reference": "0045", "Booking Date": "2026-11-03", "Expense Type": "Hotels", "Currency": "EUR", "Amount (Local)": "200", "Traveler Name": "B" },
    { "Booking Type": "Flights", "Supplier Name": "Air", "Supplier Reference": "Z9", "Booking Date": "8/1/2026", "Expense Type": "Flights", "Currency": "AUD", "Amount (Local)": "50", "Traveler Name": "C" },
  ]);
  const checksum = checksumOf(new Uint8Array(buffer));
  const parsed = parseImportWorkbook(new Uint8Array(buffer), checksum, true);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  // Date did NOT shift across a timezone boundary.
  assert.equal(parsed.rows[0].normalized.bookingDate, "2026-11-03");
  // Leading-zero reference preserved as text.
  assert.equal(parsed.rows[0].normalized.supplierReference, "0045");
  // Two rows share a supplier reference -> grouped together, flagged as duplicate-reference candidates.
  assert.equal(parsed.rows[0].groupKey, parsed.rows[1].groupKey);
  // Ambiguous date and unsupported currency are reported with source columns.
  assert.equal(parsed.rows[2].disposition, "ERROR");
  assert.ok(parsed.rows[2].errors.some((e) => e.column === "Booking Date"));
  assert.ok(parsed.rows[2].errors.some((e) => e.column === "Currency"));
});

test("import parser drops finance-protected columns without finance permission", () => {
  const buffer = buildWorkbook([{ "Booking Type": "Hotels", "Supplier Name": "Acme", "Booking Date": "2026-08-01", "Expense Type": "Hotels", "Amount (USD)": "100", "Billing Status": "BILLED" }]);
  const parsed = parseImportWorkbook(new Uint8Array(buffer), "chk2", /* canFinance */ false);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.rows[0].normalized.amountUsd, null);
  assert.equal(parsed.rows[0].normalized.billingStatus, null);
  assert.ok(parsed.rows[0].errors.some((e) => e.message.startsWith("Dropped:")));
});

test("import workflow: preview, confirm grouping, replay dedup, stale preview, scope, finance, no AP side effects", async () => {
  const importer = await createUser(["travel:access", "travel:draft", "travel:import", "travel:finance"]);
  const noImport = await createUser(["travel:access", "travel:draft"]);
  const other = await createUser(["travel:access", "travel:draft", "travel:import"]);
  const project = await db.paymentProject.create({ data: { name: `TI Project ${suffix}`, code: `TIP-${suffix}` } });
  projectIds.push(project.id);

  const paymentsBefore = await db.paymentRequest.count();
  const confirmationsBefore = await db.paymentConfirmation.count();

  // One reservation (shared group) with two travelers, plus one standalone booking, plus one error row.
  const buffer = buildWorkbook([
    { "Reservation Group": "RG-1", "Booking Type": "Hotels", "Supplier Name": "Booking.com", "Supplier Reference": "BR-1", "Booking Date": "2026-08-01", "Expense Type": "Hotels", "Currency": "EUR", "Amount (Local)": "100", "Amount (USD)": "110", "Project Code": `TIP-${suffix}`, "Traveler Name": "Alice" },
    { "Reservation Group": "RG-1", "Booking Type": "Hotels", "Supplier Name": "Booking.com", "Supplier Reference": "BR-1", "Booking Date": "2026-08-01", "Expense Type": "Hotels", "Currency": "EUR", "Amount (Local)": "150", "Amount (USD)": "165", "Project Code": `TIP-${suffix}`, "Traveler Name": "Bob" },
    { "Booking Type": "Flights", "Supplier Name": "Airline", "Supplier Reference": "FL-9", "Booking Date": "2026-08-02", "Expense Type": "Flights", "Currency": "USD", "Amount (Local)": "300", "Amount (USD)": "300", "Traveler Name": "Carol" },
    { "Booking Type": "", "Supplier Name": "", "Booking Date": "", "Expense Type": "", "Traveler Name": "Dave" }, // all required blank -> ERROR
  ]);

  // Permissions: non-importer blocked on template and preview.
  assert.equal((await api("/api/travel/imports/template", noImport.cookie)).status, 403);
  assert.equal((await api("/api/travel/imports", noImport.cookie, { method: "POST", body: uploadForm(buffer) })).status, 403);
  assert.equal((await api("/api/travel/imports/template", importer.cookie)).status, 200);

  // Preview.
  const preview = await api("/api/travel/imports", importer.cookie, { method: "POST", body: uploadForm(buffer) });
  assert.equal(preview.status, 201);
  const batch = await preview.json();
  assert.equal(batch.rowCount, 4);
  assert.equal(batch.validCount, 3); // three valid, one error row
  assert.equal(batch.errorCount, 1);
  assert.equal(batch.proposedGroups, 3); // RG-1 (2 rows) + FL-9 + the error row's own group

  // Scope: another importer cannot read this batch.
  assert.equal((await api(`/api/travel/imports/${batch.id}`, other.cookie)).status, 404);
  // Stale preview version rejected.
  assert.equal((await api(`/api/travel/imports/${batch.id}/confirm`, importer.cookie, { method: "POST", body: JSON.stringify({ previewVersion: 999 }) })).status, 409);

  // Confirm: 3 rows commit into 2 bookings; the error row is skipped.
  const confirmResponse = await api(`/api/travel/imports/${batch.id}/confirm`, importer.cookie, { method: "POST", body: JSON.stringify({ previewVersion: batch.previewVersion }) });
  assert.equal(confirmResponse.status, 200);
  const { outcome } = await confirmResponse.json();
  assert.equal(outcome.created, 3);
  assert.equal(outcome.skipped, 1);
  const bookingsAfter = await db.travelBooking.count({ where: { createdById: importer.user.id } });
  const expensesAfter = await db.travelExpense.count({ where: { booking: { createdById: importer.user.id } } });
  assert.equal(bookingsAfter, 2); // RG-1 grouped two travelers into one booking
  assert.equal(expensesAfter, 3);
  // Finance columns imported (importer has finance).
  const grouped = await db.travelBooking.findFirst({ where: { createdById: importer.user.id, supplierReference: "BR-1" }, include: { expenses: true } });
  assert.equal(grouped?.expenses.length, 2);
  assert.ok(grouped?.expenses.every((e) => e.amountUsd !== null));

  // Replay the SAME file: a fresh preview + confirm must create zero new records (idempotent).
  const replayPreview = await api("/api/travel/imports", importer.cookie, { method: "POST", body: uploadForm(buffer) }).then((r) => r.json());
  const replay = await api(`/api/travel/imports/${replayPreview.id}/confirm`, importer.cookie, { method: "POST", body: JSON.stringify({ previewVersion: replayPreview.previewVersion }) }).then((r) => r.json());
  assert.equal(replay.outcome.created, 0);
  assert.equal(replay.outcome.alreadyImported, 3);
  assert.equal(await db.travelBooking.count({ where: { createdById: importer.user.id } }), 2); // unchanged
  assert.equal(await db.travelExpense.count({ where: { booking: { createdById: importer.user.id } } }), 3); // unchanged

  // Interrupted-confirmation resume: re-confirming the first batch is safe (all already imported).
  const resume = await api(`/api/travel/imports/${batch.id}/confirm`, importer.cookie, { method: "POST", body: JSON.stringify({ previewVersion: batch.previewVersion }) }).then((r) => r.json());
  assert.equal(resume.outcome.created, 0);
  assert.equal(resume.outcome.alreadyImported, 3);

  // No payment request or confirmation was created as a side effect of importing Travel.
  assert.equal(await db.paymentRequest.count(), paymentsBefore);
  assert.equal(await db.paymentConfirmation.count(), confirmationsBefore);
});
