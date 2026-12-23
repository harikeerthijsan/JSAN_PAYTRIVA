import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

/**
 * Reads the key fields of an uploaded invoice (PDF or JPEG) with Claude, so the payment form can
 * be pre-filled. Off unless ANTHROPIC_API_KEY is set on the server: enabling it sends the invoice
 * file to Anthropic's API. Nothing is saved; the requestor reviews every value before submitting.
 */

const MODEL = process.env.INVOICE_READER_MODEL?.trim() || "claude-opus-5-6";

const dateField = z.string().nullable().describe("Date as YYYY-MM-DD, or null if not shown on the invoice");
const amountField = z.string().nullable().describe("Plain decimal number without currency symbol or thousands separators, e.g. 1250.00, or null");

const InvoiceFieldsSchema = z.object({
  vendorName: z.string().nullable().describe("Name of the company or person who issued the invoice (the seller), not the customer"),
  invoiceNumber: z.string().nullable().describe("The invoice number or reference exactly as printed"),
  invoiceDate: dateField,
  dueDate: dateField,
  serviceStartDate: dateField,
  serviceEndDate: dateField,
  currencyCode: z.string().nullable().describe("ISO 4217 code of the invoice currency, e.g. EUR, GBP, USD"),
  invoiceAmount: amountField.describe("Net amount before tax, or the total if no tax is shown separately"),
  taxAmount: amountField.describe("Total tax / VAT amount, or null if none is shown"),
  description: z.string().nullable().describe("A short description (under 120 characters) of what was purchased"),
});

export type InvoiceFields = z.infer<typeof InvoiceFieldsSchema>;

export function invoiceReaderEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

export class InvoiceReadError extends Error {}

const SYSTEM_PROMPT = `You extract data from supplier invoices for an accounts payable system.
Report only what is printed on the invoice. When a field is missing or unreadable, return null for it rather than guessing.
The vendor is the party that issued the invoice and is being paid, not the bill-to customer.
Normalize dates to YYYY-MM-DD (invoices may use day-first formats such as 05/03/2026 = 5 March 2026 when the issuer is outside the US) and amounts to plain decimals.`;

let client: Anthropic | null = null;

export async function readInvoice(file: { bytes: Uint8Array; mimeType: "application/pdf" | "image/jpeg" }): Promise<InvoiceFields> {
  if (!invoiceReaderEnabled()) throw new InvoiceReadError("Invoice reading is not enabled.");
  client ??= new Anthropic();
  const data = Buffer.from(file.bytes).toString("base64");
  const source = file.mimeType === "application/pdf"
    ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data } }
    : { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } };

  let response;
  try {
    response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      // If the model declines, the API retries on a suitable fallback model in the same call.
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(InvoiceFieldsSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: [source, { type: "text", text: "Extract the invoice fields." }] }],
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new InvoiceReadError("The invoice reader's API key is not valid. Ask an administrator to check ANTHROPIC_API_KEY.");
    if (error instanceof Anthropic.RateLimitError) throw new InvoiceReadError("The invoice reader is busy. Try again in a minute.");
    if (error instanceof Anthropic.APIError) throw new InvoiceReadError("The invoice could not be read right now. Fill in the fields manually.");
    // A malformed structured reply surfaces as a JSON parse error.
    throw new InvoiceReadError("The invoice could not be read. Fill in the fields manually.");
  }
  if (response.stop_reason !== "end_turn" || !response.parsed_output) {
    throw new InvoiceReadError("The invoice could not be read. Fill in the fields manually.");
  }
  return cleanFields(response.parsed_output);
}

/** Defensive normalization: anything that is not in the expected shape is dropped, never guessed. */
function cleanFields(fields: InvoiceFields): InvoiceFields {
  const text = (value: string | null, max: number) => (value?.trim() ? value.trim().slice(0, max) : null);
  const date = (value: string | null) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) && !Number.isNaN(Date.parse(value.trim())) ? value.trim() : null);
  const amount = (value: string | null) => {
    const normalized = value?.replace(/[\s,]/g, "") ?? "";
    return /^\d+(\.\d+)?$/.test(normalized) ? normalized : null;
  };
  const currency = fields.currencyCode?.trim().toUpperCase() ?? "";
  return {
    vendorName: text(fields.vendorName, 160),
    invoiceNumber: text(fields.invoiceNumber, 80),
    invoiceDate: date(fields.invoiceDate),
    dueDate: date(fields.dueDate),
    serviceStartDate: date(fields.serviceStartDate),
    serviceEndDate: date(fields.serviceEndDate),
    currencyCode: /^[A-Z]{3}$/.test(currency) ? currency : null,
    invoiceAmount: amount(fields.invoiceAmount),
    taxAmount: amount(fields.taxAmount),
    description: text(fields.description, 160),
  };
}
