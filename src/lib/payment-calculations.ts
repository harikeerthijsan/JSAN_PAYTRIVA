import { Prisma } from "@/generated/prisma/client";
import { normalizeInvoiceNumber, normalizeVendorName } from "@/lib/vendor-names";

export { normalizeInvoiceNumber, normalizeVendorName };

export function calculatePaymentValues(
  invoiceAmount: string,
  taxAmount: string | undefined,
  usdPerUnit: string,
) {
  const invoice = new Prisma.Decimal(invoiceAmount);
  const tax = new Prisma.Decimal(taxAmount || "0");
  const rate = new Prisma.Decimal(usdPerUnit);
  const total = invoice.plus(tax);
  return {
    invoiceAmount: invoice,
    taxAmount: tax,
    totalPayable: total,
    invoiceAmountUsd: invoice.mul(rate),
    finalValueUsd: total.mul(rate),
    exchangeRate: rate,
  };
}

/** Key that blocks submitting the same vendor invoice twice. */
export function duplicateInvoiceKey(vendorName: string, invoiceNumber: string, amount: string) {
  return ["v2", normalizeVendorName(vendorName), normalizeInvoiceNumber(invoiceNumber), new Prisma.Decimal(amount).toFixed(6)].join("\u001f");
}

/** The original key format, still stored on requests submitted before the v2 key was introduced. */
export function legacyDuplicateInvoiceKey(vendorName: string, invoiceNumber: string, amount: string) {
  return [vendorName.trim().toLocaleLowerCase("en-US"), invoiceNumber.trim().toLocaleLowerCase("en-US"), new Prisma.Decimal(amount).toFixed(6)].join("\u001f");
}

/** Both key formats, for duplicate lookups that must also catch requests stored with the old key. */
export function duplicateInvoiceKeys(vendorName: string, invoiceNumber: string, amount: string): string[] {
  return [...new Set([duplicateInvoiceKey(vendorName, invoiceNumber, amount), legacyDuplicateInvoiceKey(vendorName, invoiceNumber, amount)])];
}

export function formatAmount(value: Prisma.Decimal | string | null | undefined, decimals = 2): string {
  if (value === null || value === undefined) return "—";
  return new Prisma.Decimal(value).toFixed(decimals);
}
