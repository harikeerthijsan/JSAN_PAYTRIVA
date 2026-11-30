import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission, requireUser } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import {
  TRAVEL_READ,
  TRAVEL_DRAFT,
  TRAVEL_READ_ALL,
  DRAFT_STATUS,
  updateBookingSchema,
  bookingFieldData,
  serializeBooking,
  toAmount,
  toRuleBooking,
  toRuleExpenses,
  type ExpenseRowInput,
} from "@/lib/travel";
import { evaluateFinalization } from "@/lib/travel-rules";
import {
  TRAVEL_FINANCE, READ_PAYMENT_ACCOUNT, capRuleDependencies,
  serializeCreditShell, serializeExpenseFinance, serializeRefund, serializeTransaction,
} from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string }> };
const bookingInclude = {
  expenses: { orderBy: { createdAt: "asc" as const } },
  documents: { orderBy: { createdAt: "asc" as const } },
};
const detailInclude = {
  expenses: { orderBy: { createdAt: "asc" as const } },
  documents: { orderBy: { createdAt: "asc" as const } },
  transactions: { include: { allocations: true, paymentConfirmation: true }, orderBy: { createdAt: "asc" as const } },
  refunds: { include: { receipts: true }, orderBy: { createdAt: "asc" as const } },
  creditShells: { include: { usages: true }, orderBy: { createdAt: "asc" as const } },
};

// Sentinels thrown inside the transaction so a failed guard rolls back every change atomically.
class TravelWriteError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export async function GET(_request: Request, context: RouteContext) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!auth.user.permissions.includes(TRAVEL_READ) && !auth.user.permissions.includes(TRAVEL_DRAFT)) {
    return jsonError("You do not have permission to view travel bookings.", 403);
  }
  const { id } = await context.params;
  const booking = await db.travelBooking.findUnique({ where: { id }, include: detailInclude });
  // Creator-scoped by default; org-wide readers (travel:read_all) may open any booking. A booking the
  // caller may not read is reported as not found, never leaked.
  const canReadAll = auth.user.permissions.includes(TRAVEL_READ_ALL);
  if (!booking || (booking.createdById !== auth.user.id && !canReadAll)) return jsonError("Travel booking not found.", 404);
  // Review/validation summary (excludes the duplicate scan, which has its own endpoint).
  const validation = evaluateFinalization(toRuleBooking(booking), toRuleExpenses(booking.expenses));

  // Restricted financial detail (allocations, amounts, account, refunds, credit shells) is gated by
  // the finance capability; a travel:access-only viewer never receives it. Payment account is further gated by payments:read_payment_account.
  const canFinance = auth.user.permissions.includes(TRAVEL_FINANCE);
  const canReadAccount = auth.user.permissions.includes(READ_PAYMENT_ACCOUNT);
  const finance = canFinance
    ? {
        expenses: booking.expenses.map(serializeExpenseFinance),
        transactions: booking.transactions.map((transaction) => serializeTransaction(transaction, canReadAccount)),
        refunds: booking.refunds.map(serializeRefund),
        creditShells: booking.creditShells.map(serializeCreditShell),
        capDependencies: capRuleDependencies(),
      }
    : null;

  return NextResponse.json({
    ...serializeBooking(booking),
    validation,
      finance,
    canFinance,
  });
}

export async function PATCH(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_DRAFT);
  if ("response" in access) return access.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = updateBookingSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;
  const { id } = await context.params;

  const rows = input.expenses;
  if (rows) {
    const uniqueIds = new Set(rows.map((row) => row.id));
    if (uniqueIds.size !== rows.length) return jsonError("Traveler rows must have distinct identifiers.", 400);
  }

  const current = await db.travelBooking.findUnique({ where: { id }, select: { id: true, createdById: true, status: true } });
  if (!current || current.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);
  if (current.status !== DRAFT_STATUS) return jsonError("Only draft travel bookings can be edited.", 409);

  const { ip, userAgent } = auditContext(request);
  try {
    const result = await db.$transaction(async (tx) => {
      // Optimistic-concurrency guard first: if the version no longer matches, no part of this
      // update is applied. The row filter also re-checks ownership and draft status.
      const claimed = await tx.travelBooking.updateMany({
        where: { id, createdById: access.user.id, status: DRAFT_STATUS, version: input.expectedVersion },
        data: { ...bookingFieldData(input), version: { increment: 1 }, updatedById: access.user.id },
      });
      if (claimed.count !== 1) throw new TravelWriteError(409, "This booking changed since you loaded it. Reload to continue.");

      if (rows) {
        await applyExpenseRows(tx, id, rows);
      }

      const booking = await tx.travelBooking.findUniqueOrThrow({ where: { id }, include: bookingInclude });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_BOOKING_UPDATED",
        entityType: "TRAVEL_BOOKING",
        entityId: id,
        // No sensitive payload: record only non-sensitive counts and version.
        summary: `Updated travel draft (${booking.expenses.length} traveler rows).`,
        newValue: { version: booking.version, expenseCount: booking.expenses.length },
        ip,
        userAgent,
      });
      return booking;
    });
    return NextResponse.json(serializeBooking(result));
  } catch (error) {
    if (error instanceof TravelWriteError) return jsonError(error.message, error.status);
    console.error("Travel booking update failed.", error);
    return jsonError("The travel booking could not be saved. Please try again.", 500);
  }
}

type Tx = Prisma.TransactionClient;

// Declaratively sync the booking's traveler rows to the supplied set, keyed by stable row IDs:
// rows present with an existing id are updated, new ids are created, and omitted rows are removed.
async function applyExpenseRows(tx: Tx, bookingId: string, rows: ExpenseRowInput[]): Promise<void> {
  const payloadIds = rows.map((row) => row.id);

  // Reject any supplied row id that belongs to a different booking.
  if (payloadIds.length) {
    const found = await tx.travelExpense.findMany({ where: { id: { in: payloadIds } }, select: { id: true, bookingId: true } });
    if (found.some((row) => row.bookingId !== bookingId)) {
      throw new TravelWriteError(400, "A traveler row does not belong to this booking.");
    }
  }

  // Resolve and validate selected IDs against active records, then snapshot their display fields.
  const travelerIds = [...new Set(rows.map((row) => normalizeId(row.travelerUserId)).filter((value): value is string => Boolean(value)))];
  const projectIds = [...new Set(rows.map((row) => normalizeId(row.projectId)).filter((value): value is string => Boolean(value)))];
  const [users, projects] = await Promise.all([
    travelerIds.length ? tx.user.findMany({ where: { id: { in: travelerIds }, isActive: true }, select: { id: true, fullName: true } }) : Promise.resolve([]),
    projectIds.length ? tx.paymentProject.findMany({ where: { id: { in: projectIds }, isActive: true }, select: { id: true, name: true, code: true } }) : Promise.resolve([]),
  ]);
  if (users.length !== travelerIds.length) throw new TravelWriteError(400, "A selected traveler is not an active employee.");
  if (projects.length !== projectIds.length) throw new TravelWriteError(400, "A selected project is no longer active.");
  const userById = new Map(users.map((user) => [user.id, user]));
  const projectById = new Map(projects.map((project) => [project.id, project]));

  const existing = await tx.travelExpense.findMany({ where: { bookingId }, select: { id: true } });
  const existingIds = new Set(existing.map((row) => row.id));
  const keepIds = new Set(payloadIds);
  const toDelete = [...existingIds].filter((rowId) => !keepIds.has(rowId));
  if (toDelete.length) await tx.travelExpense.deleteMany({ where: { id: { in: toDelete }, bookingId } });

  for (const row of rows) {
    const travelerUserId = normalizeId(row.travelerUserId);
    const projectId = normalizeId(row.projectId);
    const user = travelerUserId ? userById.get(travelerUserId) : null;
    const project = projectId ? projectById.get(projectId) : null;
    const data = {
      travelerUserId: travelerUserId ?? null,
      projectId: projectId ?? null,
      travelerName: user?.fullName ?? null,
      travelerEmployeeRef: null,
      projectCode: project?.code ?? null,
      projectName: project?.name ?? null,
      expenseType: row.expenseType?.trim() || null,
      currencyCode: row.currencyCode?.trim().toUpperCase() || null,
      amountLocal: toAmount(row.amountLocal),
      amountUsd: toAmount(row.amountUsd),
      remarks: row.remarks?.trim() || null,
    };
    if (existingIds.has(row.id)) {
      await tx.travelExpense.update({ where: { id: row.id }, data });
    } else {
      await tx.travelExpense.create({ data: { id: row.id, bookingId, ...data } });
    }
  }
}

function normalizeId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
