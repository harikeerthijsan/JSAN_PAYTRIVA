import test from "node:test";
import assert from "node:assert/strict";
import { compareDocumentFields, type DocumentAnalysis } from "./document-comparison";
import { fieldsFromText } from "./document-extraction";

test("extracts explicit unique labelled invoice fields and keeps source evidence", () => {
  const fields = fieldsFromText(`Vendor: Example Services\nInvoice number: INV-842\nInvoice date: 2026-12-27\nDue date: 28/12/2026\nCurrency: GBP\nSubtotal: £1,250.00\nVAT Amount: 250.00\nTotal payable: 1500.00`);
  assert.equal(fields.vendorName?.value, "Example Services");
  assert.equal(fields.invoiceNumber?.value, "INV-842");
  assert.equal(fields.dueDate?.value, "2026-12-28");
  assert.equal(fields.invoiceAmount?.value, "1250.00");
  assert.equal(fields.taxAmount?.value, "250.00");
  assert.equal(fields.totalPayable?.value, "1500.00");
  assert.match(fields.invoiceAmount?.evidence ?? "", /Subtotal/);
});

test("ambiguous dates, amounts and conflicting values are not guessed", () => {
  const fields = fieldsFromText(`Invoice date: 05/03/2026\nSubtotal: 1,234\nInvoice number: INV-ONE\nInvoice number: INV-TWO`);
  assert.equal(fields.invoiceDate, undefined);
  assert.equal(fields.invoiceAmount, undefined);
  assert.equal(fields.invoiceNumber, undefined);
});

test("compares amounts exactly and flags changed and missing entered values", () => {
  const analysis: DocumentAnalysis = { version: 1, engine: "local", analyzedAt: "2026-12-30", status: "read", note: "", fields: {
    vendorName: { value: "Example  Corp", evidence: "Vendor: Example Corp" },
    invoiceAmount: { value: "0012.500", evidence: "Subtotal: 12.500" },
    invoiceNumber: { value: "INV-1", evidence: "Invoice number: INV-1" },
  } };
  const rows = compareDocumentFields(analysis, { vendorName: "example corp", invoiceAmount: "12.5", invoiceNumber: "INV-2" });
  assert.equal(rows.find((row) => row.field === "vendorName")?.matches, true);
  assert.equal(rows.find((row) => row.field === "invoiceAmount")?.matches, true);
  assert.equal(rows.find((row) => row.field === "invoiceNumber")?.matches, false);
  assert.equal(compareDocumentFields(analysis, {}).every((row) => !row.matches), true);
});
