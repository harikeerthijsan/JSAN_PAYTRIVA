import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import {
  HEADER,
  PAYMENT_IMPORT_COLUMNS,
  PAYMENT_IMPORT_SHEET,
  buildPaymentImportTemplate,
  checkImportRow,
  masterLabel,
  parsePaymentWorkbook,
  type ColumnKey,
  type MasterLists,
} from "./payment-import";

const lists: MasterLists = {
  entities: [{ id: "cm0entity0000000000000001", name: "JSAN Consulting GmbH", code: "JSAN-DE" }],
  costCenters: [{ id: "cm0center0000000000000001", name: "Operations", code: "OPS" }],
  projects: [{ id: "cm0project000000000000001", name: "Client onboarding", code: "PRJ-104" }],
  currencies: [{ code: "EUR", name: "Euro", decimalPlaces: 2 }, { code: "USD", name: "US dollar", decimalPlaces: 2 }],
};
const now = new Date("2026-12-24T10:00:00Z");
const good: Partial<Record<ColumnKey, unknown>> = {
  vendorName: "Acme", invoiceNumber: "INV-1", description: "Supplies", billTo: "JSAN-DE", billFrom: "Acme",
  invoiceDate: "2026-12-01", currencyCode: "eur", invoiceAmount: 1250.5, dueDate: "2026-12-31",
  costCenter: "ops", project: "Client onboarding", invoiceFile: "INV-1.pdf",
};

// ExcelJS declares its own Buffer type; the bytes are the same.
async function templateBytes(): Promise<ExcelJS.Buffer> {
  return (await buildPaymentImportTemplate(lists)) as unknown as ExcelJS.Buffer;
}

function workbook(rows: Array<Partial<Record<ColumnKey, unknown>>>, headers = PAYMENT_IMPORT_COLUMNS.map((column) => column.header)): Uint8Array {
  const keys = PAYMENT_IMPORT_COLUMNS.map((column) => column.key);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...rows.map((row) => keys.map((key) => row[key] ?? ""))]), PAYMENT_IMPORT_SHEET);
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

test("payment import: the template has dropdowns and no example data", async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await templateBytes());
  assert.deepEqual(book.worksheets.map((sheet) => sheet.name), [PAYMENT_IMPORT_SHEET, "How to fill in", "Lists"]);
  const sheet = book.getWorksheet(PAYMENT_IMPORT_SHEET)!;
  assert.equal(sheet.getCell("A1").value, `${HEADER.vendorName} *`);
  assert.match(String(sheet.getCell(2, PAYMENT_IMPORT_COLUMNS.findIndex((column) => column.key === "invoiceNumber") + 1).value), /^SAMPLE-/);
  const billTo = PAYMENT_IMPORT_COLUMNS.findIndex((column) => column.key === "billTo") + 1;
  const validation = sheet.getCell(2, billTo).dataValidation;
  assert.equal(validation?.type, "list");
  assert.match(String(validation?.formulae?.[0]), /Lists/);
  assert.equal(book.getWorksheet("Lists")!.getCell("D2").value, masterLabel(lists.projects[0]));
  // The sample rows are valid apart from being samples, so they are refused only for that.
  const parsed = parsePaymentWorkbook(new Uint8Array(await buildPaymentImportTemplate(lists)));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(parsed.rows.length, 2);
  for (const row of parsed.rows) assert.deepEqual(Object.keys(checkImportRow(row, lists, now).errors), [HEADER.invoiceNumber]);
});

test("payment import: a row filled in the template the way a user would is read", async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await templateBytes());
  const sheet = book.getWorksheet(PAYMENT_IMPORT_SHEET)!;
  const at = (key: ColumnKey) => PAYMENT_IMPORT_COLUMNS.findIndex((column) => column.key === key) + 1;
  const values: Partial<Record<ColumnKey, ExcelJS.CellValue>> = {
    vendorName: "Acme", invoiceNumber: "00042", description: "Supplies", billTo: lists.entities[0].name, billFrom: "Acme",
    invoiceDate: new Date(Date.UTC(2026, 11, 1)), currencyCode: "EUR", invoiceAmount: 99.9, dueDate: new Date(Date.UTC(2026, 11, 31)),
    costCenter: masterLabel(lists.costCenters[0]), project: masterLabel(lists.projects[0]),
  };
  // The user types over sample row 2 and clears sample row 3.
  for (const column of PAYMENT_IMPORT_COLUMNS) {
    sheet.getCell(2, at(column.key)).value = values[column.key] ?? null;
    sheet.getCell(3, at(column.key)).value = null;
  }
  const parsed = parsePaymentWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;
  assert.equal(parsed.rows.length, 1, "the formatted empty rows are not counted");
  const { input, errors } = checkImportRow(parsed.rows[0], lists, now);
  assert.deepEqual(errors, {});
  assert.equal(input.invoiceNumber, "00042");
  assert.equal(input.invoiceDate, "2026-12-01");
  assert.equal(input.costCenterId, lists.costCenters[0].id);
  assert.equal(input.projectId, lists.projects[0].id);
});

test("payment import: names and codes resolve, amounts and dates are read", () => {
  const parsed = parsePaymentWorkbook(workbook([good, {}, {}]));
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

test("payment import: files made with the first template are still read", () => {
  const oldHeaders = ["Vendor name", "Invoice number", "Description", "Bill To entity", "Bill From", "Invoice date", "Service period start", "Service period end", "Currency", "Invoice amount", "Tax amount", "Due date", "Cost center", "Project", "Invoice file name"];
  const parsed = parsePaymentWorkbook(workbook([good], oldHeaders));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  if (parsed.ok) assert.deepEqual(checkImportRow(parsed.rows[0], lists, now).errors, {});
});

test("payment import: missing and unknown values are reported by column", () => {
  const parsed = parsePaymentWorkbook(workbook([{ ...good, vendorName: "", billTo: "Nope Ltd", invoiceDate: "12/01/2026", invoiceAmount: "12,50x" }]));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const { errors } = checkImportRow(parsed.rows[0], lists, now);
  assert.match(errors[HEADER.vendorName], /required/);
  assert.match(errors[HEADER.billTo], /not an active entity/);
  assert.match(errors[HEADER.invoiceDate], /real date/);
  assert.match(errors[HEADER.invoiceAmount], /number/);
});

test("payment import: missing column and row limit are refused", () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Vendor name"], ["Acme"]]), PAYMENT_IMPORT_SHEET);
  const parsed = parsePaymentWorkbook(new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer));
  assert.equal(parsed.ok, false);
  const many = parsePaymentWorkbook(workbook(Array.from({ length: 201 }, () => good)));
  assert.equal(many.ok, false);
});
