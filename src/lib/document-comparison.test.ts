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

test("recognizes common French, German and Spanish invoice labels without guessing dates", () => {
  for (const [text, vendor, total] of [
    ["Fournisseur: Exemple SARL\nNuméro de facture: FR-123\nDate de facture: 28/12/2026\nMontant HT: 1 250,00 €\nMontant TVA: 250,00 €\nTotal à payer: 1 500,00 €", "Exemple SARL", "1500.00"],
    ["Lieferant: Beispiel GmbH\nRechnungsnummer: DE-123\nRechnungsdatum: 28.12.2026\nNettobetrag: 1.250,00 EUR\nMehrwertsteuerbetrag: 250,00 EUR\nGesamtbetrag: 1.500,00 EUR", "Beispiel GmbH", "1500.00"],
    ["Proveedor: Ejemplo SL\nNúmero de factura: ES-123\nFecha de factura: 28/12/2026\nBase imponible: 1250,00 EUR\nImporte de IVA: 250,00 EUR\nTotal a pagar: 1500,00 EUR", "Ejemplo SL", "1500.00"],
    ["Fornitore: Esempio SRL\nNumero fattura: IT-123\nData fattura: 28/12/2026\nImponibile: 1250,00 EUR\nImporto IVA: 250,00 EUR\nTotale da pagare: 1500,00 EUR", "Esempio SRL", "1500.00"],
    ["Fornecedor: Exemplo LDA\nNúmero da fatura: PT-123\nData da fatura: 28/12/2026\nValor líquido: 1250,00 EUR\nValor do IVA: 250,00 EUR\nValor a pagar: 1500,00 EUR", "Exemplo LDA", "1500.00"],
    ["Leverancier: Voorbeeld BV\nFactuurnummer: NL-123\nFactuurdatum: 28/12/2026\nNettobedrag: 1250,00 EUR\nBTW-bedrag: 250,00 EUR\nTotaal te betalen: 1500,00 EUR", "Voorbeeld BV", "1500.00"],
  ]) {
    const fields = fieldsFromText(text);
    assert.equal(fields.vendorName?.value, vendor);
    assert.equal(fields.invoiceDate?.value, "2026-12-28");
    assert.equal(fields.invoiceAmount?.value, "1250.00");
    assert.equal(fields.taxAmount?.value, "250.00");
    assert.equal(fields.totalPayable?.value, total);
    assert.ok(fields.invoiceNumber?.value);
  }
  assert.equal(fieldsFromText("Fecha de factura: 05/03/2026").invoiceDate, undefined);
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
