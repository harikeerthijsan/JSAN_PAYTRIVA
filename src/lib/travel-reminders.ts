import "server-only";
import { Prisma, TravelBookingStatus, TravelRefundStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";

// Travel reminder generation for the supervised notification worker. These are in-app only:
// Travel reminder email cadence and recipients are not yet approved, so email is deferred. Each
// reminder is deduplicated by a per-day stable event key against Notification's (userId, eventKey)
// unique constraint, so retries and concurrent/repeated worker runs never duplicate a reminder.
// Recipient access and the item's unresolved condition are re-checked at generation time; resolved
// items and recipients who have lost access are skipped. Messages carry no amounts or traveler PII.

export const TRAVEL_REMINDER_CATEGORY = "travel_reminders";
const TRAVEL_ACCESS_KEYS = ["travel:access", "travel:draft"];

// Recipient must still be active and still hold a Travel read capability.
const accessibleCreator: Prisma.UserWhereInput = {
  isActive: true,
  permissions: { some: { permission: { key: { in: TRAVEL_ACCESS_KEYS } } } },
};

async function insertReminder(userId: string, eventKey: string, title: string, message: string): Promise<number> {
  const result = await db.notification.createMany({
    data: [{ userId, eventKey, category: TRAVEL_REMINDER_CATEGORY, title, message, href: "/travel/bookings" }],
    skipDuplicates: true,
  });
  return result.count;
}

export async function generateTravelReminders(now = new Date()): Promise<number> {
  const dayKey = now.toISOString().slice(0, 10);
  let queued = 0;

  // Bookings missing an invoice.
  const missingInvoice = await db.travelBooking.findMany({
    where: { status: { not: TravelBookingStatus.CANCELLED }, documents: { none: { kind: "INVOICE" } }, createdBy: accessibleCreator },
    select: { id: true, bookingNumber: true, createdById: true },
    take: 500,
  });
  for (const booking of missingInvoice) {
    queued += await insertReminder(booking.createdById, `travel:invoice:${booking.id}:${dayKey}`, "Travel booking missing an invoice", `${booking.bookingNumber ?? "A travel booking"} has no invoice attached.`);
  }

  // Finalized bookings with at least one unbilled traveler expense.
  const pendingBilling = await db.travelBooking.findMany({
    where: { status: TravelBookingStatus.FINALIZED, expenses: { some: { billingStatus: "NOT_BILLED" } }, createdBy: accessibleCreator },
    select: { id: true, bookingNumber: true, createdById: true },
    take: 500,
  });
  for (const booking of pendingBilling) {
    queued += await insertReminder(booking.createdById, `travel:billing:${booking.id}:${dayKey}`, "Travel billing pending", `${booking.bookingNumber ?? "A travel booking"} has traveler expenses awaiting billing.`);
  }

  // Outstanding (not fully received) refunds on non-cancelled bookings.
  const outstandingRefunds = await db.travelRefund.findMany({
    where: { status: { not: TravelRefundStatus.RECEIVED }, booking: { status: { not: TravelBookingStatus.CANCELLED }, createdBy: accessibleCreator } },
    select: { id: true, booking: { select: { bookingNumber: true, createdById: true } } },
    take: 500,
  });
  for (const refund of outstandingRefunds) {
    queued += await insertReminder(refund.booking.createdById, `travel:refund:${refund.id}:${dayKey}`, "Travel refund outstanding", `An expected refund on ${refund.booking.bookingNumber ?? "a travel booking"} has not been fully received.`);
  }

  return queued;
}
