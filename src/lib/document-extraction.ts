import "server-only";
import { execFile } from "node:child_process";
import { chown, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type DocumentAnalysis, type DocumentField, type DetectedValue } from "./document-comparison";
import { type DocumentLanguage } from "./document-languages";

const exec = promisify(execFile);
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 3;
const TIMEOUT = 20_000;
const dropPrivileges = typeof process.getuid === "function" && process.getuid() === 0;
const options = { timeout: TIMEOUT, maxBuffer: 1024 * 1024, encoding: "utf8" as const, ...(dropPrivileges ? { uid: 65534, gid: 65534 } : {}) };
let activeAnalyses = 0;

function amount(input: string): string | null {
  let value = input.trim().replace(/^(?:USD|EUR|GBP|INR|\$|€|£|₹)\s*/i, "").replace(/\s*(?:USD|EUR|GBP|INR|\$|€|£|₹)$/i, "").trim();
  if (!/^[\d., ]+$/.test(value)) return null;
  value = value.replace(/ /g, "");
  if (/^\d{1,3}([,.]\d{3})+$/.test(value)) return null; // A single separator may be a decimal or a thousands mark.
  if (/^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(value)) value = value.replace(/,/g, "");
  else if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(value)) value = value.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d{1,2}$/.test(value)) value = value.replace(",", ".");
  return /^\d{1,13}(?:\.\d{1,2})?$/.test(value) ? value : null;
}
function date(input: string): string | null {
  const value = input.trim();
  let year: number, month: number, day: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const numeric = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(value);
  if (iso) { year = +iso[1]; month = +iso[2]; day = +iso[3]; }
  else if (numeric) {
    const first = +numeric[1], second = +numeric[2];
    if (first <= 12 && second <= 12) return null; // Day/month ambiguity is not resolved by guessing.
    year = +numeric[3]; day = first > 12 ? first : second; month = first > 12 ? second : first;
  } else return null;
  const formatted = `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
  const parsed = new Date(`${formatted}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === formatted ? formatted : null;
}

/** Only explicit, unique labelled values are suggested. Missing and ambiguous values stay unknown. */
export function fieldsFromText(text: string): Partial<Record<DocumentField, DetectedValue>> {
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const specs: [DocumentField, RegExp, (value: string) => string | null][] = [
    ["vendorName", /^(?:vendor|supplier|seller|from|fournisseur|vendeur|lieferant|verkäufer|proveedor|vendedor|fornitore|fornecedor|leverancier)\s*[:#-]\s*(.+)$/iu, (v) => v.trim().slice(0, 160) || null],
    ["billFrom", /^(?:bill from|facturé par|rechnung von|facturado por|fatturato da|faturado por|gefactureerd door)\s*[:#-]\s*(.+)$/iu, (v) => v.trim().slice(0, 160) || null],
    ["billTo", /^(?:bill to|billed to|factur[ée] [àa]|destinataire de facturation|rechnung an|facturado a|fatturato a|faturado a|gefactureerd aan)\s*[:#-]\s*(.+)$/iu, (v) => v.trim().slice(0, 160) || null],
    ["invoiceNumber", /^(?:invoice\s*(?:number|no\.?|#)|invoice\s*id|(?:numéro|n°|no\.?)\s*(?:de\s*)?facture|rechnungsnummer|rechnungs-nr\.?|(?:número|nº|n°)\s*(?:de\s*)?factura|numero fattura|(?:número|numero) da fatura|factuurnummer)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/._-]{1,99})$/iu, (v) => v],
    ["invoiceDate", /^(?:invoice date|date of invoice|issued date|date de facture|date de la facture|rechnungsdatum|fecha de factura|fecha de la factura|data fattura|data da fatura|factuurdatum)\s*[:#-]?\s*(.+)$/iu, date],
    ["dueDate", /^(?:due date|payment due|pay by|date d['’]échéance|date d['’]echeance|fälligkeitsdatum|fecha de vencimiento|data di scadenza|data de vencimento|vervaldatum)\s*[:#-]?\s*(.+)$/iu, date],
    ["currencyCode", /^(?:currency|devise|währung|moneda|valuta|moeda)\s*[:#-]?\s*(USD|EUR|GBP|INR)$/iu, (v) => v.toUpperCase()],
    ["invoiceAmount", /^(?:subtotal|sub-total|net amount|amount before tax|sous-total|montant hors taxe|montant ht|nettobetrag|zwischensumme|importe neto|base imponible|imponibile|valor líquido|valor liquido|nettobedrag)\s*[:#-]?\s*(.+)$/iu, amount],
    ["taxAmount", /^(?:tax amount|total tax|vat amount|total vat|montant tva|total tva|mehrwertsteuerbetrag|umsatzsteuerbetrag|importe de iva|total iva|importo iva|valor do iva|btw-bedrag)\s*[:#-]?\s*(.+)$/iu, amount],
    ["totalPayable", /^(?:total payable|amount due|total due|grand total|montant [àa] payer|total [àa] payer|gesamtbetrag|zahlbetrag|importe a pagar|total a pagar|totale da pagare|valor a pagar|totaal te betalen)\s*[:#-]?\s*(.+)$/iu, amount],
  ];
  const result: Partial<Record<DocumentField, DetectedValue>> = {};
  for (const [field, pattern, normalize] of specs) {
    const found = lines.flatMap((line) => { const match = pattern.exec(line); const value = match ? normalize(match[1]) : null; return value ? [{ value, evidence: line.slice(0, 240) }] : []; });
    if (found.length && new Set(found.map((v) => v.value.toLowerCase())).size === 1) result[field] = found[0];
  }
  return result;
}

function result(status: DocumentAnalysis["status"], note: string, fields: DocumentAnalysis["fields"] = {}): DocumentAnalysis {
  return { version: 1, status, engine: "local", analyzedAt: new Date().toISOString(), note, fields };
}

async function analyzeDocumentInternal(bytes: Uint8Array, mimeType: string, language: DocumentLanguage): Promise<DocumentAnalysis> {
  if (!["application/pdf", "image/jpeg"].includes(mimeType)) return result("unsupported", "Automatic extraction supports PDF and JPEG. Review this document manually.");
  if (bytes.byteLength > MAX_BYTES) return result("unsupported", "Automatic extraction supports files up to 10 MB. Review this document manually.");
  const folder = await mkdtemp(join(tmpdir(), "paytriva-document-"));
  try {
    const file = join(folder, mimeType === "application/pdf" ? "document.pdf" : "document.jpg");
    await writeFile(file, bytes, { mode: 0o600 });
    if (dropPrivileges) { await chown(folder, 65534, 65534); await chown(file, 65534, 65534); }
    let text = "";
    let partial = false;
    const ocr = async (path: string) => {
      const available = await exec("tesseract", ["--list-langs"], options);
      const languages = language === "auto" ? ["eng", "fra", "deu", "spa"] : language === "eng" ? ["eng"] : [language, "eng"];
      if (languages.some((item) => !available.stdout.split(/\s+/).includes(item))) throw new Error("OCR language data is unavailable");
      const output = await exec("tesseract", [path, "stdout", "-l", languages.join("+")], options);
      if (/failed loading language|error opening data file/i.test(output.stderr)) throw new Error("OCR language data could not be loaded");
      return output.stdout;
    };
    if (mimeType === "application/pdf") {
      const info = await exec("pdfinfo", [file], options);
      const pages = Number(/^Pages:\s+(\d+)/mi.exec(info.stdout)?.[1] ?? 0);
      if (!pages) return result("failed", "Unable to determine the PDF page count. Review it manually.");
      partial = pages > MAX_PAGES;
      const extracted = await exec("pdftotext", ["-f", "1", "-l", String(MAX_PAGES), "-layout", file, "-"], options);
      text = extracted.stdout;
      if (text.replace(/\s/g, "").length < 40 || Object.keys(fieldsFromText(text)).length === 0) {
        await exec("pdftoppm", ["-f", "1", "-l", String(MAX_PAGES), "-scale-to", "2000", "-png", file, join(folder, "page")], options);
        const pagesToRead = (await readdir(folder)).filter((name) => /^page-\d+\.png$/.test(name)).sort();
        for (const page of pagesToRead) text += `\n${await ocr(join(folder, page))}`;
      }
    } else text = await ocr(file);
    const fields = fieldsFromText(text);
    if (!Object.keys(fields).length) return result("unreadable", "No unambiguous labelled fields were found. Review this document manually.");
    return result(partial ? "partial" : "read", partial ? `Only the first ${MAX_PAGES} pages were checked; review all pages.` : `Locally extracted labelled fields (${language}); verify against the document.`, fields);
  } catch {
    return result("failed", "Local extraction failed or timed out. Review the document manually.");
  } finally { await rm(folder, { recursive: true, force: true }); }
}

// Bound the expensive native parsers per application instance. A busy system fails open to
// manual review, never a false match or an automatic approval.
export async function analyzeDocument(bytes: Uint8Array, mimeType: string, language: DocumentLanguage = "eng"): Promise<DocumentAnalysis> {
  if (activeAnalyses >= 2) return result("failed", "Local extraction is busy. Review this document manually.");
  activeAnalyses += 1;
  try { return await analyzeDocumentInternal(bytes, mimeType, language); }
  catch { return result("failed", "Local extraction is unavailable. Review this document manually."); }
  finally { activeAnalyses -= 1; }
}
