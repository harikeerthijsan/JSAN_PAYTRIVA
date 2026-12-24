import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { sendChangeAlert, usersWithPermission } from "@/lib/change-alerts";
import {
  TRAVEL_DRAFT,
  TRAVEL_READ_ALL,
  DRAFT_STATUS,
  FINALIZED_STATUS,
  finalizeBookingSchema,
  findDuplicateCandidates,
  serializeBooking,
  toRuleBooking,
  toRuleExpenses,
} from "@/lib/travel";
import { evaluateFinalization } from "@/lib/travel-rules";
import { TRAVEL_EXPENSE } from "@/lib/expense-claim-rules";
import { autoRecordBookingFinance } from "@/lib/travel-auto-finance";

type RouteContext = { params: Promise<{ id: string }> };
const bookingInclude = {
  expenses: { orderBy: { createdAt: "asc" as const } },
  documents: { orderBy: { createdAt: "asc" as const } },
};

// Revalidate the complete booking server-side and, when the approved baseline requirements are
// met, transition DRAFT -> FINALIZED under a version guard. Blockers return 422 with actionable
// field errors; unresolved-rule dependencies are always explained in the response.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_DRAFT);
  if ("response" in access) return access.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = finalizeBookingSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id } = await context.params;

  const booking = await db.travelBooking.findUnique({ where: { id }, include: bookingInclude });
  if (!booking || booking.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);
  if (booking.status !== DRAFT_STATUS) return jsonError("Only draft travel bookings can be finalized.", 409);

  const duplicates = await findDuplicateCandidates(db, access.user.id, booking);
  const evaluation = evaluateFinalization(toRuleBooking(booking), toRuleExpenses(booking.expenses), duplicates.count);
  if (evaluation.blockers.length) {
    return NextResponse.json(
      { error: "This booking cannot be finalized yet.", blockers: evaluation.blockers, warnings: evaluation.warnings, ruleDependencies: evaluation.ruleDependencies },
      { status: 422 },
    );
  }

  const { ip, userAgent } = auditContext(request);
  try {
    const result = await db.$transaction(async (tx) => {
      const claimed = await tx.travelBooking.updateMany({
        where: { id, createdById: access.user.id, status: DRAFT_STATUS, version: parsed.data.expectedVersion },
        data: { status: FINALIZED_STATUS, finalizedAt: new Date(), finalizedById: access.user.id, version: { increment: 1 } },
      });
      if (claimed.count !== 1) return null;
      const finalized = await tx.travelBooking.findUniqueOrThrow({ where: { id }, include: bookingInclude });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_BOOKING_FINALIZED",
        entityType: "TRAVEL_BOOKING",
        entityId: id,
        summary: `Finalized travel booking ${finalized.bookingNumber ?? id}.`,
        newValue: { status: FINALIZED_STATUS, version: finalized.version },
        ip,
        userAgent,
      });
      return finalized;
    });
    if (!result) return jsonError("This booking changed since you loaded it. Reload to continue.", 409);
    // Fill in the Finance section (payment, split between travelers, USD/EUR) so it needs no manual work.
    await autoRecordBookingFinance(id, { id: access.user.id, fullName: access.user.fullName })
      .catch((error: unknown) => console.error("Automatic travel finance failed.", id, error instanceof Error ? error.message : error));
    const label = `${result.bookingNumber ?? result.supplierName ?? id}${result.supplierName && result.bookingNumber ? ` (${result.supplierName})` : ""}`;
    // External bills go to the Expense Team, who claim the cost back from the client.
    const expenseTeam = result.billType === "EXTERNAL" ? await usersWithPermission(TRAVEL_EXPENSE) : [];
    if (expenseTeam.length) {
      await sendChangeAlert({
        recipients: expenseTeam, actorId: access.user.id, category: "change_alerts",
        event: "expense-claim-new", href: "/travel/expense-claims?status=NEW",
        title: "New external booking for an expense number",
        message: `${access.user.fullName} finalized external travel booking ${label}. Add the expense number in Expense claims.`,
      });
    }
    const alreadyAlerted = new Set(expenseTeam);
    await sendChangeAlert({
      recipients: (await usersWithPermission(TRAVEL_READ_ALL)).filter((userId) => !alreadyAlerted.has(userId)), actorId: access.user.id, category: "change_alerts",
      event: "travel-finalized", href: "/travel/bookings",
      title: "Travel booking finalized",
      message: `${access.user.fullName} finalized travel booking ${result.bookingNumber ?? result.supplierName ?? id}${result.supplierName && result.bookingNumber ? ` (${result.supplierName})` : ""}.`,
    });
    return NextResponse.json({ ...serializeBooking(result), warnings: evaluation.warnings, ruleDependencies: evaluation.ruleDependencies });
  } catch (error) {
    console.error("Travel booking finalize failed.", error);
    return jsonError("The travel booking could not be finalized. Please try again.", 500);
  }
}
