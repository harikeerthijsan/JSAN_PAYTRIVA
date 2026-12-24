import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { PAYMENT_IMPORT_COLUMNS, buildPaymentImportTemplate, checkImportRow, parsePaymentWorkbook, type MasterLists } from "./payment-import";

const lists: MasterLists = {
  entities: [{ id: "cm0entity0000000000000001", name: "JSAN Consulting GmbH", code: "JSAN-DE" }],
  costCenters: [{ id: "cm0center0000000000000001", name: "Operations", code: "OPS" }],
  projects: [{ id: "cm0project000000000000001", name: "Client onboarding", code: "PRJ-104" }],
  currencies: [{ code: "EUR", name: "Euro", decimalPlaces: 2 }, { code: "USD", name: "US dollar", decimalPlaces: 2 }],
};
const headers = PAYMENT_IMPORT_COLUMNS.map((column) => column.header);

function workbook(rows: unknown[][]): Uint8Array {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...rows]), "Requests");
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
}
const good = ["Acme", "Supplies", "JSAN-DE", "Acme", "INV-1", "2026-12-01", "", "", "eur", 1250.5, "", "2026-12-31", "ops", "Client onboarding", "INV-1.pdf"];
const now = new Date("2026-12-24T10:00:00Z");

test("payment import: the template round-trips through the reader", () => {
  const parsed = parsePaymentWorkbook(new Uint8Array(buildPaymentImportTemplate(lists)));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.rows.length, 1);
    const checked = checkImportRow(parsed.rows[0], lists, now);
    assert.deepEqual(checked.errors, {}, JSON.stringify(checked.errors));
  }
});

test("payment import: names and codes resolve, amounts and dates are read", () => {
  const parsed = parsePaymentWorkbook(workbook([good, [], ["", "", "", "", "", "", "", "", "", "", "", "", "", "", ""]]));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(parsed.rows.length, 1, "empty rows are skipped");
  const { input, errors } = checkImportRow(parsed.rows[0], lists, now);
  assert.deepEqual(errors, {});
  assert.equal(input.billToEntityId, lists.entities[0].id);
  assert.equal(input.costCenterId, lists.costCenters[0].id);
  assert.equal(input.projectId, lists.projects[0].id);
  assert.equal(input.currencyCode, "EUR");
  assert.equal(input.invoiceAmount, "1250.5");
  assert.equal(parsed.rows[0].values.invoiceFile, "INV-1.pdf");
});

test("payment import: missing and unknown values are reported by column", () => {
  const bad = [...good];
  bad[0] = ""; // vendor
  bad[2] = "Nope Ltd"; // entity
  bad[5] = "12/01/2026"; // ambiguous date
  bad[9] = "12,50x"; // amount
  const parsed = parsePaymentWorkbook(workbook([bad]));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const { errors } = checkImportRow(parsed.rows[0], lists, now);
  assert.match(errors["Vendor name"], /required/);
  assert.match(errors["Bill To entity"], /not an active entity/);
  assert.match(errors["Invoice date"], /yyyy-mm-dd/);
  assert.match(errors["Invoice amount"], /number/);
});

test("payment import: missing column and row limit are refused", () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Vendor name"], ["Acme"]]), "Requests");
  const parsed = parsePaymentWorkbook(new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer));
  assert.equal(parsed.ok, false);
  const many = parsePaymentWorkbook(workbook(Array.from({ length: 201 }, () => good)));
  assert.equal(many.ok, false);
});
