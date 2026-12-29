import "server-only";
import { Prisma, PaymentStatus } from "@/generated/prisma/client";

const sortMap = {
  createdAt: "createdAt",
  submittedAt: "submittedAt",
  dueDate: "dueDate",
  vendorName: "vendorName",
  transactionId: "transactionId",
  status: "status",
  invoiceAmount: "invoiceAmount",
  invoiceAmountUsd: "invoiceAmountUsd",
} as const;

function validDate(value: string | null) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * The payment request list filters (search, status, project, vendor, created-date range and sort),
 * shared by the on-screen list and the Excel download so both always show the same requests.
 * Org-wide readers never see other people's drafts; everyone else sees only their own requests.
 */
export function paymentRequestFilters(url: URL, viewer: { id: string; readAll: boolean; canApprove?: boolean }):
  { where: Prisma.PaymentRequestWhereInput; orderBy: Prisma.PaymentRequestOrderByWithRelationInput; filters: string[] } | { error: string } {
  const params = url.searchParams;
  const requestedSort = params.get("sort") as keyof typeof sortMap | null;
  const sort = sortMap[requestedSort ?? "createdAt"] ?? "createdAt";
  const direction = params.get("direction") === "asc" ? "asc" : "desc";
  const search = params.get("search")?.trim().slice(0, 100);
  const statusValue = params.get("status");
  const status = Object.values(PaymentStatus).includes(statusValue as PaymentStatus) ? (statusValue as PaymentStatus) : undefined;
  const projectId = params.get("projectId");
  const vendor = params.get("vendor")?.slice(0, 100);
  const transactionId = params.get("transactionId")?.trim().slice(0, 100);
  const requestor = params.get("requestor")?.trim().slice(0, 100);
  const invoiceAmount = params.get("invoiceAmount")?.trim();
  const invoiceAmountUsd = params.get("invoiceAmountUsd")?.trim();
  const dueOn = params.get("dueOn");
  const submittedOn = params.get("submittedOn");
  if ([invoiceAmount, invoiceAmountUsd].some((value) => value && !/^\d{1,14}(?:\.\d{1,6})?$/.test(value))) return { error: "Amount filters must be valid positive numbers." };
  if (!validDate(dueOn) || !validDate(submittedOn)) return { error: "Date filters must be valid calendar dates." };
  const dateFrom = params.get("dateFrom");
  const dateTo = params.get("dateTo");
  if (!validDate(dateFrom) || !validDate(dateTo)) return { error: "Date filters must be valid calendar dates." };

  const where: Prisma.PaymentRequestWhereInput = {
    ...(viewer.readAll
      ? { AND: [{ status: { not: PaymentStatus.DRAFT } }, ...(status ? [{ status }] : [])] }
      : { AND: [{ OR: [{ requestorId: viewer.id }, ...(viewer.canApprove ? [{ status: PaymentStatus.PENDING_APPROVAL, approvalAssignments: { some: { approverId: viewer.id, resolvedAt: null } } }] : [])] }, ...(status ? [{ status }] : [])] }),
    ...(transactionId ? { transactionId: { contains: transactionId, mode: "insensitive" } } : {}),
    ...(requestor ? { requestor: { fullName: { contains: requestor, mode: "insensitive" } } } : {}),
    ...(invoiceAmount ? { invoiceAmount: { equals: new Prisma.Decimal(invoiceAmount) } } : {}),
    ...(invoiceAmountUsd ? { invoiceAmountUsd: { equals: new Prisma.Decimal(invoiceAmountUsd) } } : {}),
    ...(dueOn ? { dueDate: { gte: new Date(`${dueOn}T00:00:00.000Z`), lte: new Date(`${dueOn}T23:59:59.999Z`) } } : {}),
    ...(submittedOn ? { submittedAt: { gte: new Date(`${submittedOn}T00:00:00.000Z`), lte: new Date(`${submittedOn}T23:59:59.999Z`) } } : {}),
    ...(projectId ? { projectId } : {}),
    ...(vendor ? { vendorName: { contains: vendor, mode: "insensitive" } } : {}),
    ...(dateFrom || dateTo ? {
      createdAt: {
        ...(dateFrom ? { gte: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
        ...(dateTo ? { lte: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
      },
    } : {}),
    ...(search ? {
      OR: [
        { transactionId: { contains: search, mode: "insensitive" } },
        { vendorName: { contains: search, mode: "insensitive" } },
        { invoiceNumber: { contains: search, mode: "insensitive" } },
        { project: { name: { contains: search, mode: "insensitive" } } },
        { requestor: { fullName: { contains: search, mode: "insensitive" } } },
      ],
    } : {}),
  };
  const filters = [
    search ? `Search: ${search}` : null,
    status ? `Status: ${status.replaceAll("_", " ")}` : null,
    vendor ? `Vendor: ${vendor}` : null,
    projectId ? "Project: filtered" : null,
    dateFrom ? `Created from: ${dateFrom}` : null,
    dateTo ? `Created to: ${dateTo}` : null,
  ].filter((value): value is string => Boolean(value));
  return { where, orderBy: { [sort]: direction }, filters };
}

/** Accounts Payable (payments:read_all) and platform administrators can download the request list. */
export function canExportPaymentRequests(permissions: readonly string[]) {
  return permissions.includes("payments:read_all") || permissions.includes("platform:admin");
}
