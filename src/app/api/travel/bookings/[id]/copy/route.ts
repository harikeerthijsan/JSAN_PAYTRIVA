import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_DRAFT, DRAFT_STATUS, copyBookingSchema, newBookingNumber, serializeBooking } from "@/lib/travel";

type RouteContext = { params: Promise<{ id: string }> };
const bookingInclude = {
  expenses: { orderBy: { createdAt: "asc" as const } },
  documents: { orderBy: { createdAt: "asc" as const } },
};

// Copy a booking into a fresh independent draft with a new ID and booking number. Reusable trip
// context and traveler/project selections are copied; supplier references, PNRs, dates, amounts,
// documents and finalize/cancel state are cleared so they must be reconfirmed.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_DRAFT);
  if ("response" in access) return access.response;
  let body: unknown = {};
  try {
    body = (await request.json()) ?? {};
  } catch {
    body = {};
  }
  const parsed = copyBookingSchema.safeParse(body);
  if (!parsed.success) return jsonError("Invalid copy request.", 400);
  const { id } = await context.params;

  // Caller may only copy a booking they are authorized to read (creator-scoped).
  const source = await db.travelBooking.findUnique({ where: { id }, include: { expenses: { orderBy: { createdAt: "asc" } } } });
  if (!source || source.createdById !== access.user.id) return jsonError("Travel booking not found.", 404);

  const { ip, userAgent } = auditContext(request);
  try {
    const created = await db.$transaction(async (tx) => {
      const draft = await tx.travelBooking.create({
        data: {
          clientRequestId: parsed.data.clientRequestId ?? randomUUID(),
          createdById: access.user.id,
          status: DRAFT_STATUS,
          bookingNumber: newBookingNumber(),
          // Reusable trip context.
          bookingType: source.bookingType,
          supplierName: source.supplierName,
          singleProjectEntry: source.singleProjectEntry,
          country: source.country,
          fromCity: source.fromCity,
          toCity: source.toCity,
          currencyCode: source.currencyCode,
          remarks: source.remarks,
          billType: source.billType,
          paymentSource: source.paymentSource,
          // Cleared for reconfirmation: references/PNR, dates, amount, approver, and all finalize/cancel state.
          approvedByName: null,
          supplierReference: null,
          pnr: null,
          bookingDate: null,
          checkInDate: null,
          checkOutDate: null,
          amount: null,
          expenses: {
            create: source.expenses.map((expense) => ({
              travelerUserId: expense.travelerUserId,
              projectId: expense.projectId,
              travelerName: expense.travelerName,
              travelerEmployeeRef: expense.travelerEmployeeRef,
              projectCode: expense.projectCode,
              projectName: expense.projectName,
              expenseType: expense.expenseType,
              // Amounts and currency must be re-entered; no documents, claims, or FX are copied.
              currencyCode: null,
              amountLocal: null,
              amountUsd: null,
              remarks: expense.remarks,
            })),
          },
        },
        include: bookingInclude,
      });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_BOOKING_COPIED",
        entityType: "TRAVEL_BOOKING",
        entityId: draft.id,
        summary: `Copied from travel booking ${source.bookingNumber ?? id} into ${draft.bookingNumber}.`,
        newValue: { sourceId: id, newId: draft.id },
        ip,
        userAgent,
      });
      return draft;
    });
    return NextResponse.json(serializeBooking(created), { status: 201 });
  } catch (error) {
    console.error("Travel booking copy failed.", error);
    return jsonError("The travel booking could not be copied. Please try again.", 500);
  }
}
