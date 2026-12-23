import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { auditContext, recordAuditSafe } from "@/lib/audit";
import { paymentStatusLabel } from "@/lib/payment-requests";
import { canExportPaymentRequests, paymentRequestFilters } from "@/lib/payment-request-filters";
import { buildExportResponse, type ReportCellValue, type ReportTable } from "@/lib/report-export";

const EXPORT_LIMIT = 10_000;

const day = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : null);
const num = (value: Prisma.Decimal | null | undefined) => (value === null || value === undefined ? null : Number(value.toString()));

const COLUMNS = [
  { key: "transactionId", label: "Transaction ID" },
  { key: "status", label: "Status" },
  { key: "requestor", label: "Requestor" },
  { key: "requestorEmail", label: "Requestor email" },
  { key: "vendorName", label: "Vendor / merchant / driver name" },
  { key: "description", label: "Description" },
  { key: "billTo", label: "Bill to (entity)" },
  { key: "billFrom", label: "Bill from" },
  { key: "invoiceNumber", label: "Invoice number" },
  { key: "invoiceDate", label: "Invoice date" },
  { key: "serviceStartDate", label: "Service period start" },
  { key: "serviceEndDate", label: "Service period end" },
  { key: "servicePeriod", label: "Service period" },
  { key: "currencyCode", label: "Currency" },
  { key: "invoiceAmount", label: "Invoice amount" },
  { key: "taxAmount", label: "Tax amount" },
  { key: "totalPayable", label: "Total payable" },
  { key: "exchangeRate", label: "Exchange rate (USD per unit)" },
  { key: "exchangeRateSource", label: "Exchange rate source" },
  { key: "conversionDate", label: "Rate date" },
  { key: "invoiceAmountUsd", label: "Invoice value (USD)" },
  { key: "finalValueUsd", label: "Final value (USD)" },
  { key: "dueDate", label: "Due date" },
  { key: "costCenter", label: "Cost center" },
  { key: "project", label: "Project" },
  { key: "invoiceFile", label: "Invoice file" },
  { key: "attachments", label: "Attachments" },
  { key: "createdAt", label: "Created" },
  { key: "submittedAt", label: "Submitted" },
  { key: "plannedPaymentDate", label: "Scheduled payment date" },
  { key: "paidDate", label: "Paid date" },
  { key: "amountPaid", label: "Amount paid" },
  { key: "paidCurrency", label: "Paid currency" },
  { key: "amountPaidUsd", label: "Amount paid (USD)" },
  { key: "paymentReference", label: "Payment reference" },
  { key: "paymentMethod", label: "Payment method" },
];

// The payment request list as an Excel file, with exactly the filters applied on screen. Every field
// of the request form is included; anything not filled in is left blank.
export async function GET(request: Request) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  const permissions = access.user.permissions;
  if (!canExportPaymentRequests(permissions)) return jsonError("You do not have permission to download payment requests.", 403);

  const url = new URL(request.url);
  const filtered = paymentRequestFilters(url, { id: access.user.id, readAll: permissions.includes("payments:read_all") });
  if ("error" in filtered) return jsonError(filtered.error, 400);

  const rows = await db.paymentRequest.findMany({
    where: filtered.where,
    orderBy: filtered.orderBy,
    take: EXPORT_LIMIT,
    include: {
      requestor: { select: { fullName: true, email: true } },
      billToEntity: { select: { name: true, code: true } },
      costCenter: { select: { name: true, code: true } },
      project: { select: { name: true, code: true } },
      documents: { select: { kind: true, filename: true }, orderBy: { createdAt: "asc" } },
      paymentSchedule: { select: { plannedDate: true } },
      paymentConfirmation: { select: { actualPaymentDate: true, amountPaid: true, currencyCode: true, amountPaidUsd: true, paymentReference: true, paymentMethod: true } },
    },
  });

  const named = (item: { name: string; code: string | null } | null) => (item ? (item.code ? `${item.name} (${item.code})` : item.name) : null);
  const tableRows: Array<Record<string, ReportCellValue>> = rows.map((item) => {
    const start = day(item.serviceStartDate);
    const end = day(item.serviceEndDate);
    const paid = item.paymentConfirmation;
    return {
      transactionId: item.transactionId,
      status: paymentStatusLabel(item.status),
      requestor: item.requestor.fullName,
      requestorEmail: item.requestor.email,
      vendorName: item.vendorName,
      description: item.description,
      billTo: named(item.billToEntity),
      billFrom: item.billFrom,
      invoiceNumber: item.invoiceNumber,
      invoiceDate: day(item.invoiceDate),
      serviceStartDate: start,
      serviceEndDate: end,
      servicePeriod: start && end ? `${start} to ${end}` : start ?? end,
      currencyCode: item.currencyCode,
      invoiceAmount: num(item.invoiceAmount),
      taxAmount: num(item.taxAmount),
      totalPayable: num(item.totalPayable),
      exchangeRate: num(item.exchangeRate),
      exchangeRateSource: item.exchangeRateSource,
      conversionDate: day(item.conversionDate),
      invoiceAmountUsd: num(item.invoiceAmountUsd),
      finalValueUsd: num(item.finalValueUsd),
      dueDate: day(item.dueDate),
      costCenter: named(item.costCenter),
      project: named(item.project),
      invoiceFile: item.documents.filter((document) => document.kind === "INVOICE").map((document) => document.filename).join(", ") || null,
      attachments: item.documents.filter((document) => document.kind === "ATTACHMENT").map((document) => document.filename).join(", ") || null,
      createdAt: day(item.createdAt),
      submittedAt: day(item.submittedAt),
      plannedPaymentDate: day(item.paymentSchedule?.plannedDate),
      paidDate: day(paid?.actualPaymentDate),
      amountPaid: num(paid?.amountPaid),
      paidCurrency: paid?.currencyCode ?? null,
      amountPaidUsd: num(paid?.amountPaidUsd),
      paymentReference: paid?.paymentReference ?? null,
      paymentMethod: paid?.paymentMethod ?? null,
    };
  });

  const now = new Date();
  const table: ReportTable = {
    title: "PAYTRIVA · Payment requests",
    columns: COLUMNS,
    rows: tableRows,
    meta: {
      generatedAt: now.toISOString(),
      filters: [
        ...(filtered.filters.length ? filtered.filters : ["Filters: none"]),
        `${tableRows.length} request${tableRows.length === 1 ? "" : "s"}${tableRows.length === EXPORT_LIMIT ? ` (first ${EXPORT_LIMIT.toLocaleString()} only; narrow the filters)` : ""}`,
      ],
    },
  };
  const { ip, userAgent } = auditContext(request);
  await recordAuditSafe({
    actorId: access.user.id, actorName: access.user.fullName, action: "PAYMENT_REQUESTS_EXPORTED",
    entityType: "PAYMENT_REQUEST", entityId: "export",
    newValue: { rows: tableRows.length, filters: filtered.filters }, ip, userAgent,
  });
  return buildExportResponse("xlsx", `paytriva-payment-requests-${now.toISOString().slice(0, 10)}`, table);
}
