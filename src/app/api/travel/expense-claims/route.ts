import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { buildExportResponse, type ReportTable } from "@/lib/report-export";
import { EXPENSE_CLAIM_LABELS, EXPENSE_CLAIM_STATUSES, type ExpenseClaimStatusKey } from "@/lib/expense-claim-rules";
import { canViewClaims, claimListSelect, claimQueueWhere, serializeClaimRow } from "@/lib/expense-claims";

const PAGE_SIZE = 25;
const EXPORT_LIMIT = 5000;

// The Expense Team's queue of external travel bookings, with filters and an XLSX export.
// status=NEW lists bookings that have no expense number yet.
export async function GET(request: Request) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  if (!canViewClaims(access.user.permissions)) return jsonError("You do not have permission to view expense claims.", 403);

  const url = new URL(request.url);
  const status = url.searchParams.get("status")?.trim() ?? "";
  const search = url.searchParams.get("search")?.trim().slice(0, 120) ?? "";
  const format = url.searchParams.get("format") ?? "json";
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  if (status && status !== "NEW" && !(EXPENSE_CLAIM_STATUSES as readonly string[]).includes(status)) return jsonError("Select a valid claim status.", 400);
  if (format !== "json" && format !== "xlsx") return jsonError("Export format must be json or xlsx.", 400);

  const filters: Prisma.TravelBookingWhereInput[] = [claimQueueWhere];
  if (status === "NEW") filters.push({ expenseClaim: { is: null } });
  else if (status) filters.push({ expenseClaim: { is: { status: status as ExpenseClaimStatusKey } } });
  if (search) {
    filters.push({
      OR: [
        { bookingNumber: { contains: search, mode: "insensitive" } },
        { supplierName: { contains: search, mode: "insensitive" } },
        { supplierReference: { contains: search, mode: "insensitive" } },
        { pnr: { contains: search, mode: "insensitive" } },
        { expenseClaim: { is: { expenseNumber: { contains: search, mode: "insensitive" } } } },
      ],
    });
  }
  const where: Prisma.TravelBookingWhereInput = { AND: filters };
  const orderBy: Prisma.TravelBookingOrderByWithRelationInput[] = [{ finalizedAt: "desc" }, { createdAt: "desc" }];

  if (format === "xlsx") {
    const rows = (await db.travelBooking.findMany({ where, orderBy, select: claimListSelect, take: EXPORT_LIMIT })).map(serializeClaimRow);
    const now = new Date();
    const table: ReportTable = {
      title: "PAYTRIVA Travel · Expense claims",
      columns: [
        { key: "bookingNumber", label: "Booking #" }, { key: "supplierName", label: "Supplier" }, { key: "bookingDate", label: "Booking date" },
        { key: "route", label: "Route" }, { key: "createdByName", label: "Travel Desk" }, { key: "bookedAmount", label: "Booked amount" },
        { key: "bookedCurrency", label: "Booked currency" }, { key: "expenseNumber", label: "Expense #" }, { key: "claimStatus", label: "Claim status" },
        { key: "approvedAmount", label: "Approved amount" }, { key: "approvedCurrency", label: "Approved currency" },
        { key: "difference", label: "Not approved (same currency)" }, { key: "comment", label: "Latest comment" }, { key: "updatedAt", label: "Last updated" },
      ],
      rows: rows.map((row) => {
        const sameCurrency = row.claim?.approvedAmount && row.bookedAmount && row.claim.approvedCurrency === row.bookedCurrency;
        return {
          bookingNumber: row.bookingNumber, supplierName: row.supplierName, bookingDate: row.bookingDate, route: row.route,
          createdByName: row.createdByName,
          bookedAmount: row.bookedAmount === null ? null : Number(row.bookedAmount), bookedCurrency: row.bookedCurrency,
          expenseNumber: row.claim?.expenseNumber ?? null,
          claimStatus: row.claim ? EXPENSE_CLAIM_LABELS[row.claim.status] : "Awaiting expense number",
          approvedAmount: row.claim?.approvedAmount ? Number(row.claim.approvedAmount) : null,
          approvedCurrency: row.claim?.approvedCurrency ?? null,
          difference: sameCurrency ? Number((Number(row.bookedAmount) - Number(row.claim!.approvedAmount)).toFixed(6)) : null,
          comment: row.claim?.comment ?? null,
          updatedAt: row.claim?.updatedAt.slice(0, 10) ?? null,
        };
      }),
      meta: { generatedAt: now.toISOString(), filters: [status ? `Status: ${status === "NEW" ? "Awaiting expense number" : EXPENSE_CLAIM_LABELS[status as ExpenseClaimStatusKey]}` : "Status: all", ...(search ? [`Search: ${search}`] : [])] },
    };
    return buildExportResponse("xlsx", `paytriva-expense-claims-${now.toISOString().slice(0, 10)}`, table);
  }

  const [total, rows, grouped, awaiting] = await Promise.all([
    db.travelBooking.count({ where }),
    db.travelBooking.findMany({ where, orderBy, select: claimListSelect, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    db.expenseClaim.groupBy({ by: ["status"], where: { booking: claimQueueWhere }, _count: { _all: true } }),
    db.travelBooking.count({ where: { AND: [claimQueueWhere, { status: "FINALIZED", expenseClaim: { is: null } }] } }),
  ]);
  const counts: Record<string, number> = { NEW: awaiting };
  for (const group of grouped) counts[group.status] = group._count._all;
  return NextResponse.json({ items: rows.map(serializeClaimRow), total, page, pageSize: PAGE_SIZE, counts });
}
