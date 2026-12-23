import { NextResponse } from "next/server";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAuditSafe } from "@/lib/audit";
import { InvoiceReadError, invoiceReaderEnabled, readInvoice } from "@/lib/invoice-reader";
import { validateFileType } from "@/lib/payment-file-validation";

const MAX_BYTES = 10 * 1024 * 1024;
const HOURLY_LIMIT = 40;
const usage = new Map<string, { windowStart: number; count: number }>();

function withinHourlyLimit(userId: string): boolean {
  const now = Date.now();
  const entry = usage.get(userId);
  if (!entry || now - entry.windowStart > 60 * 60_000) {
    usage.set(userId, { windowStart: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= HOURLY_LIMIT;
}

/** Whether "Fill from invoice" is available, so the form can show or hide the button. */
export async function GET() {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  return NextResponse.json({ enabled: invoiceReaderEnabled() });
}

/** Reads an invoice file and returns suggested form values. The file is not stored. */
export async function POST(request: Request) {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  if (!invoiceReaderEnabled()) return jsonError("Invoice reading is not enabled on this server.", 404);
  if (!withinHourlyLimit(auth.user.id)) return jsonError("You have read many invoices in the last hour. Try again later or fill in the fields manually.", 429);

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return jsonError("Choose an invoice file to read.", 400);
  if (file.size === 0 || file.size > MAX_BYTES) return jsonError("The invoice must be a PDF or JPEG of at most 10 MB.", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = validateFileType(file.name, file.type, bytes);
  if (mimeType !== "application/pdf" && mimeType !== "image/jpeg") return jsonError("Only PDF and JPEG invoices can be read automatically.", 400);

  const { ip, userAgent } = auditContext(request);
  try {
    const fields = await readInvoice({ bytes, mimeType });
    // Logged without the extracted values: only that a file was read, by whom.
    await recordAuditSafe({
      actorId: auth.user.id, actorName: auth.user.fullName, action: "INVOICE_READ_AUTOMATICALLY",
      entityType: "PAYMENT_REQUEST", entityId: "invoice-reader",
      newValue: { fileName: file.name.slice(0, 200), bytes: file.size, fieldsFound: Object.values(fields).filter(Boolean).length },
      ip, userAgent,
    });
    return NextResponse.json({ fields });
  } catch (error) {
    if (error instanceof InvoiceReadError) return jsonError(error.message, 502);
    console.error("Invoice reading failed.", error instanceof Error ? error.name : "Unknown error");
    return jsonError("The invoice could not be read. Fill in the fields manually.", 502);
  }
}
