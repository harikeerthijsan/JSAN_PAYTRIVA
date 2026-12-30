import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeDocument } from "../src/lib/document-extraction";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Builds a small PDF containing only synthetic test data. */
function syntheticPdf(): Buffer {
  const lines = ["Vendor: Example Services", "Invoice number: INV-842", "Invoice date: 2026-12-27", "Due date: 28/12/2026", "Currency: GBP", "Subtotal: 1250.00", "VAT Amount: 250.00", "Total payable: 1500.00"];
  const stream = `BT /F1 12 Tf 40 750 Td ${lines.map((line) => `(${line}) Tj 0 -22 Td`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n"; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test("local extraction reads a synthetic PDF and returns evidence without an external provider", async () => {
  const analysis = await analyzeDocument(syntheticPdf(), "application/pdf");
  assert.equal(analysis.status, "read");
  assert.equal(analysis.engine, "local");
  assert.equal(analysis.fields.invoiceNumber?.value, "INV-842");
  assert.equal(analysis.fields.totalPayable?.value, "1500.00");
});

test("unsupported and invalid documents require manual review", async () => {
  const unsupported = await analyzeDocument(Buffer.from("spreadsheet"), "application/vnd.ms-excel");
  assert.equal(unsupported.status, "unsupported");
  const invalid = await analyzeDocument(Buffer.from("%PDF-not-a-real-document"), "application/pdf");
  assert.equal(invalid.status, "failed");
  assert.deepEqual(invalid.fields, {});
});

for (const [language, expected] of [["fra", "FR-123"], ["deu", "DE-123"], ["spa", "ES-123"], ["ita", "IT-123"], ["por", "PT-123"], ["nld", "NL-123"]] as const) {
  const available = execFileSync("tesseract", ["--list-langs"], { encoding: "utf8" }).split(/\s+/).includes(language);
  test(`local OCR reads a synthetic ${language} image`, { skip: !available && !process.env.CI }, async () => {
    assert.ok(available, `Missing required OCR language: ${language}`);
    const folder = mkdtempSync(join(tmpdir(), "paytriva-ocr-fixture-"));
    try {
      const file = join(folder, "synthetic.jpg");
      execFileSync("python3", ["tests/fixtures/ocr/create_synthetic.py", language, file]);
      const analysis = await analyzeDocument(readFileSync(file), "image/jpeg", language);
      assert.equal(analysis.fields.invoiceNumber?.value, expected);
      assert.equal(analysis.fields.invoiceAmount?.value, "1250.00");
      assert.equal(analysis.fields.totalPayable?.value, "1500.00");
      if (["fra", "deu", "spa"].includes(language)) {
        const automatic = await analyzeDocument(readFileSync(file), "image/jpeg", "auto");
        assert.equal(automatic.fields.invoiceNumber?.value, expected);
        assert.equal(automatic.fields.totalPayable?.value, "1500.00");
      }
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
}
