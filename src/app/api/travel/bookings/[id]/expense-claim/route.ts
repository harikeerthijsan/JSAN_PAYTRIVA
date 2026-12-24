import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { sendChangeAlert } from "@/lib/change-alerts";
import { EXPENSE_CLAIM_LABELS, evaluateClaimUpdate, expenseClaimUpdateSchema, isClaimable } from "@/lib/expense-claim-rules";
import { canManageClaims, canViewClaims, serializeClaim, serializeClaimEvent } from "@/lib/expense-claims";
import { canReadTravelBooking } from "@/lib/travel-access";
import { markBookingBilled } from "@/lib/travel-auto-finance";

type RouteContext = { params: Promise<{ id: string }> };

class ClaimWriteError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

// The expense claim for one booking, with its full history. Readable by the booking's creator,
// org-wide travel readers and the Expense Team.
export async function GET(_request: Request, context: RouteContext) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  const { id } = await context.params;
  const booking = await db.travelBooking.findUnique({
    where: { id },
    select: {
      id: true, status: true, billType: true, createdById: true,
      expenseClaim: { include: { updatedBy: { select: { fullName: true } }, events: { orderBy: { createdAt: "desc" } } } },
    },
  });
  const permissions = access.user.permissions;
  const canRead = booking && (canReadTravelBooking(permissions, access.user.id, booking) || canViewClaims(permissions));
  if (!booking || !canRead) return jsonError("Travel booking not found.", 404);
  return NextResponse.json({
    claimable: isClaimable(booking),
    bookingStatus: booking.status,
    canManage: canManageClaims(permissions) && (isClaimable(booking) || Boolean(booking.expenseClaim)) && booking.status !== "CANCELLED",
    claim: serializeClaim(booking.expenseClaim),
    events: booking.expenseClaim?.events.map(serializeClaimEvent) ?? [],
  });
}

// Expense Team: assign or change the expense number, set the client's decision and approved amount,
// and add a comment. Every update is kept in the claim history and the audit log.
export async function PUT(request: Request, context: RouteContext) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  if (!canManageClaims(access.user.permissions)) return jsonError("Only the Expense Team can update expense claims.", 403);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = expenseClaimUpdateSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id } = await context.params;
  const { ip, userAgent } = auditContext(request);

  try {
    const result = await db.$transaction(async (tx) => {
      const booking = await tx.travelBooking.findUnique({
        where: { id },
        select: { id: true, status: true, billType: true, bookingNumber: true, supplierName: true, createdById: true, expenseClaim: true },
      });
      if (!booking) throw new ClaimWriteError(404, "Travel booking not found.");
      if (booking.status === "CANCELLED") throw new ClaimWriteError(409, "This booking was cancelled, so its claim can no longer be changed.");
      if (!isClaimable(booking)) throw new ClaimWriteError(409, "Only finalized external bookings can have an expense claim.");
      const current = booking.expenseClaim;
      // The form sends the claim version it was opened with ("" when there was no claim yet), so a
      // claim created or changed by someone else in the meantime is never silently overwritten.
      if ((current?.updatedAt.toISOString() ?? "") !== (parsed.data.expectedUpdatedAt ?? "")) {
        throw new ClaimWriteError(409, "Someone else updated this claim since you opened it. Reload to see the latest.");
      }
      const evaluation = evaluateClaimUpdate(current ? {
        expenseNumber: current.expenseNumber,
        status: current.status,
        approvedAmount: current.approvedAmount?.toString() ?? null,
        approvedCurrency: current.approvedCurrency,
      } : null, parsed.data);
      if (!evaluation.ok) return { kind: "invalid", invalid: evaluation } as const;
      const change = evaluation.change;
      const numberTaken = await tx.expenseClaim.findFirst({
        where: { expenseNumber: { equals: change.expenseNumber, mode: "insensitive" }, bookingId: { not: id } },
        select: { id: true },
      });
      if (numberTaken) return { kind: "invalid", invalid: { ok: false, error: "This expense number is already used on another booking.", fields: { expenseNumber: "Already used on another booking." } } } as const;
      const data = {
        expenseNumber: change.expenseNumber,
        status: change.status,
        approvedAmount: change.approvedAmount ? new Prisma.Decimal(change.approvedAmount) : null,
        approvedCurrency: change.approvedCurrency,
        // The latest comment is kept on the claim; older comments stay in the history.
        ...(change.comment ? { comment: change.comment } : {}),
        updatedById: access.user.id,
      };
      if (current) {
        // Guarded on the version read above, so two saves at the same moment cannot both apply.
        const updated = await tx.expenseClaim.updateMany({ where: { id: current.id, updatedAt: current.updatedAt }, data });
        if (updated.count !== 1) throw new ClaimWriteError(409, "Someone else updated this claim since you opened it. Reload to see the latest.");
      }
      const claim = current
        ? await tx.expenseClaim.findUniqueOrThrow({ where: { id: current.id }, include: { updatedBy: { select: { fullName: true } } } })
        : await tx.expenseClaim.create({ data: { ...data, bookingId: id }, include: { updatedBy: { select: { fullName: true } } } });
      await tx.expenseClaimEvent.create({
        data: {
          claimId: claim.id, actorId: access.user.id, actorName: access.user.fullName,
          fromStatus: current?.status ?? null, toStatus: change.status, expenseNumber: change.expenseNumber,
          approvedAmount: data.approvedAmount, approvedCurrency: change.approvedCurrency, comment: change.comment,
        },
      });
      // The client agreed to pay: the booking's traveler costs are now billed.
      const billedRows = change.status === "APPROVED" && current?.status !== "APPROVED" ? await markBookingBilled(tx, id, access.user.id) : 0;
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: current ? "EXPENSE_CLAIM_UPDATED" : "EXPENSE_CLAIM_CREATED",
        entityType: "TRAVEL_BOOKING",
        entityId: id,
        summary: `${current ? "Updated" : "Created"} expense claim ${change.expenseNumber} for travel booking ${booking.bookingNumber ?? id}: ${EXPENSE_CLAIM_LABELS[change.status]}.`,
        previousValue: current ? { expenseNumber: current.expenseNumber, status: current.status, approvedAmount: current.approvedAmount?.toString() ?? null, approvedCurrency: current.approvedCurrency } : undefined,
        newValue: { expenseNumber: change.expenseNumber, status: change.status, approvedAmount: change.approvedAmount, approvedCurrency: change.approvedCurrency, comment: change.comment, ...(billedRows ? { travelerCostsMarkedBilled: billedRows } : {}) },
        ip,
        userAgent,
      });
      return { kind: "saved", claim, booking, previousStatus: current?.status ?? null, change } as const;
    });
    if (result.kind === "invalid") return NextResponse.json({ error: result.invalid.error, fields: result.invalid.fields }, { status: 422 });

    const { booking, change, previousStatus } = result;
    const label = booking.bookingNumber ?? booking.supplierName ?? "your travel booking";
    const statusText = change.status === "APPROVED"
      ? `Approved: ${change.approvedCurrency} ${change.approvedAmount}`
      : EXPENSE_CLAIM_LABELS[change.status];
    await sendChangeAlert({
      recipients: [booking.createdById], actorId: access.user.id, category: "change_alerts",
      event: "expense-claim", href: `/travel/bookings?open=${booking.id}`,
      title: previousStatus === change.status ? "Expense claim comment" : `Expense claim ${EXPENSE_CLAIM_LABELS[change.status].toLowerCase()}`,
      message: `${access.user.fullName} updated expense claim ${change.expenseNumber} for ${label}. ${statusText}.${change.comment ? ` Comment: ${change.comment.slice(0, 200)}` : ""}`,
    });
    return NextResponse.json({ claim: serializeClaim(result.claim) });
  } catch (error) {
    if (error instanceof ClaimWriteError) return jsonError(error.message, error.status);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // Only reachable when two saves race: the same expense number, or the same booking's first claim.
      return jsonError("This expense number was just used, or someone else saved this claim at the same moment. Reload and try again.", 409);
    }
    console.error("Expense claim update failed.", error);
    return jsonError("The expense claim could not be saved. Please try again.", 500);
  }
}
