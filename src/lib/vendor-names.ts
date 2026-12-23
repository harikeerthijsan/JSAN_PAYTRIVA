// Vendor and invoice-number normalization shared by the server (duplicate detection) and the
// payment form (vendor suggestions). No server-only imports: this file also runs in the browser.

// Legal-form words that do not identify a vendor: "Acme Ltd.", "ACME Limited" and "Acme" are one vendor.
const LEGAL_SUFFIXES = new Set([
  "ltd", "limited", "inc", "incorporated", "llc", "llp", "lp", "plc", "gmbh", "co", "company", "corp", "corporation",
  "pvt", "private", "pte", "bv", "nv", "sa", "ag", "srl", "sarl", "oy", "ab", "as", "kg", "spa", "sl", "pty", "the",
]);

function plainLowercase(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("en-US");
}

/** Vendor identity used for duplicate detection: case, accents, punctuation, spacing and legal form are ignored. */
export function normalizeVendorName(vendorName: string): string {
  const tokens = plainLowercase(vendorName).replace(/&/g, " and ").split(/[^a-z0-9]+/).filter(Boolean);
  const meaningful = tokens.filter((token) => !LEGAL_SUFFIXES.has(token));
  return (meaningful.length ? meaningful : tokens).join("");
}

/** Invoice identity: "INV-0012", "inv 12" and "#INV/012" are the same invoice number. */
export function normalizeInvoiceNumber(invoiceNumber: string): string {
  return plainLowercase(invoiceNumber)
    .split(/[^a-z0-9]+/)
    .map((segment) => segment.replace(/(^|[a-z])0+(?=\d)/g, "$1"))
    .join("");
}
