import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { dateFromInput } from "@/lib/payment-requests";
import { duplicateInvoiceKey, duplicateInvoiceKeys } from "@/lib/payment-calculations";
import { ensureFrankfurterRate, findUsdRate } from "@/lib/exchange-rates";
import {
  HEADER,
  PAYMENT_IMPORT_MAX_BYTES,
  buildPaymentImportTemplate,
  checkImportRow,
  parsePaymentWorkbook,
  type MasterLists,
} from "@/lib/payment-import";

// Bulk upload of payment requests. GET downloads the Excel template (with the current lists of
// entities, cost centers, projects and currencies); POST checks an uploaded file and returns a
// preview. Nothing is saved here: the page then creates each request through the normal
// payment request API, so every rule of the form still applies.

async function activeLists(): Promise<MasterLists> {
  const [entities, costCenters, projects, currencies] = await Promise.all([
    db.paymentEntity.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true } }),
    db.costCenter.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true } }),
    db.paymentProject.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true } }),
    db.paymentCurrency.findMany({ where: { isActive: true }, orderBy: { code: "asc" }, select: { code: true, name: true, decimalPlaces: true } }),
  ]);
  return { entities, costCenters, projects, currencies };
}

export async function GET() {
  const access = await requirePermission("payments:create");
  if ("response" in access) return access.response;
  const buffer = await buildPaymentImportTemplate(await activeLists());
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="paytriva-payment-requests-template.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: Request) {
  const access = await requirePermission("payments:create");
  if ("response" in access) return access.response;
  let file: File | null = null;
  try {
    const form = await request.formData();
    const value = form.get("file");
    file = value instanceof File ? value : null;
  } catch {
    return jsonError("Upload the Excel file.", 400);
  }
  if (!file || !file.size) return jsonError("Choose the Excel file to upload.", 400);
  if (file.size > PAYMENT_IMPORT_MAX_BYTES) return jsonError("The Excel file is too large (at most 5 MB).", 413);
  if (!/\.xlsx$/i.test(file.name)) return jsonError("Upload the Excel template as an .xlsx file.", 400);

  const parsed = parsePaymentWorkbook(new Uint8Array(await file.arrayBuffer()));
  if (!parsed.ok) return jsonError(parsed.error, 400);
  const lists = await activeLists();
  const now = new Date();
  const checked = parsed.rows.map((row) => ({ row, ...checkImportRow(row, lists, now) }));

  // Exchange rates: fetch each currency/date once, then confirm one exists for every row.
  const rateKeys = new Map<string, { code: string; date: Date }>();
  for (const { input, errors } of checked) {
    if (!input.currencyCode || !input.invoiceDate || errors[HEADER.invoiceDate] || errors[HEADER.currencyCode]) continue;
    rateKeys.set(`${input.currencyCode}|${input.invoiceDate}`, { code: input.currencyCode, date: dateFromInput(input.invoiceDate)! });
  }
  const available = new Set<string>();
  await Promise.all([...rateKeys].map(async ([key, { code, date }]) => {
    await ensureFrankfurterRate(code, date).catch(() => undefined);
    if (await findUsdRate(db, code, date)) available.add(key);
  }));

  // Duplicates: against existing requests, and between rows of this file.
  const seen = new Map<string, number>();
  const rows = await Promise.all(checked.map(async ({ row, input, errors }) => {
    if (input.currencyCode && input.invoiceDate && rateKeys.has(`${input.currencyCode}|${input.invoiceDate}`) && !available.has(`${input.currencyCode}|${input.invoiceDate}`)) {
      errors[HEADER.currencyCode] = `No ${input.currencyCode} exchange rate is available for ${input.invoiceDate}. Ask an administrator to add one.`;
    }
    let duplicateOf: string | null = null;
    if (input.vendorName && input.invoiceNumber && input.invoiceAmount && !errors[HEADER.invoiceAmount]) {
      const key = duplicateInvoiceKey(input.vendorName, input.invoiceNumber, input.invoiceAmount);
      const earlier = seen.get(key);
      if (earlier) errors[HEADER.invoiceNumber] = `Same vendor, invoice number and amount as row ${earlier}.`;
      else seen.set(key, row.rowNumber);
      const existing = await db.paymentRequest.findFirst({
        where: { duplicateKey: { in: duplicateInvoiceKeys(input.vendorName, input.invoiceNumber, input.invoiceAmount) } },
        select: { transactionId: true, requestorId: true },
      });
      if (existing) {
        const visible = existing.requestorId === access.user.id || access.user.permissions.includes("payments:read_all");
        duplicateOf = visible ? existing.transactionId : "an existing request";
        errors[HEADER.invoiceNumber] = `Already requested (${duplicateOf}).`;
      }
    }
    const project = lists.projects.find((item) => item.id === input.projectId);
    return {
      rowNumber: row.rowNumber,
      vendorName: input.vendorName ?? "",
      invoiceNumber: input.invoiceNumber ?? "",
      invoiceAmount: input.invoiceAmount ?? row.values.invoiceAmount,
      currencyCode: input.currencyCode || row.values.currencyCode,
      dueDate: input.dueDate ?? "",
      project: project ? [project.code, project.name].filter(Boolean).join(" · ") : row.values.project,
      invoiceFile: row.values.invoiceFile,
      errors: Object.entries(errors).map(([column, message]) => ({ column, message })),
      // What the page sends to the normal payment request API for this row.
      input: { ...input, action: "draft" as const },
    };
  }));
  return NextResponse.json({ rows, ready: rows.filter((row) => !row.errors.length).length, total: rows.length });
}
