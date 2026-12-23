import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { sendChangeAlert, usersWithPermission } from "@/lib/change-alerts";
import { TRAVEL_DRAFT, TRAVEL_READ_ALL, CANCELLED_STATUS, FINALIZED_STATUS, cancelBookingSchema, serializeBooking } from "@/lib/travel";

type RouteContext = { params: Promise<{ id: string }> };
const bookingInclude = {
  expenses: { orderBy: { createdAt: "asc" as const } },
  documents: { orderBy: { createdAt: "asc" as const } },
};

// Cancel a booking with a mandatory reason under a version guard. Traveler expenses and evidence
// are preserved. A cancellation never initiates a refund, creates a credit, or changes a PAYTRIVA
// payment — it only records the actor, timestamp, and reason.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_DRAFT);
  if ("response" in access) return access.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = cancelBookingSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "A cancellation reason is required.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id } = await context.params;

  const current = await db.travelBooking.findUnique({ where: { id }, select: { id: true, createdById: true, status: true } });
  if (!current || current.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);
  if (current.status === CANCELLED_STATUS) return jsonError("This booking is already cancelled.", 409);

  const { ip, userAgent } = auditContext(request);
  try {
    const result = await db.$transaction(async (tx) => {
      const claimed = await tx.travelBooking.updateMany({
        where: { id, createdById: access.user.id, status: current.status, version: parsed.data.expectedVersion },
        data: { status: CANCELLED_STATUS, canceledAt: new Date(), canceledById: access.user.id, cancelReason: parsed.data.reason, version: { increment: 1 } },
      });
      if (claimed.count !== 1) return null;
      const canceled = await tx.travelBooking.findUniqueOrThrow({ where: { id }, include: bookingInclude });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_BOOKING_CANCELLED",
        entityType: "TRAVEL_BOOKING",
        entityId: id,
        summary: `Cancelled travel booking ${canceled.bookingNumber ?? id}.`,
        previousValue: { status: current.status },
        newValue: { status: CANCELLED_STATUS, reason: parsed.data.reason },
        ip,
        userAgent,
      });
      return canceled;
    });
    if (!result) return jsonError("This booking changed since you loaded it. Reload to continue.", 409);
    await sendChangeAlert({
      recipients: await usersWithPermission(TRAVEL_READ_ALL), actorId: access.user.id, category: "change_alerts",
      event: "travel-cancelled", href: "/travel/bookings",
      title: current.status === FINALIZED_STATUS ? "Finalized travel booking cancelled" : "Travel booking cancelled",
      message: `${access.user.fullName} cancelled travel booking ${result.bookingNumber ?? result.supplierName ?? id}. Reason: ${parsed.data.reason}`,
    });
    return NextResponse.json(serializeBooking(result));
  } catch (error) {
    console.error("Travel booking cancel failed.", error);
    return jsonError("The travel booking could not be cancelled. Please try again.", 500);
  }
}
