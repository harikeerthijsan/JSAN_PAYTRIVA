import "server-only";
import { Prisma, TravelBookingStatus, TravelRefundStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";

// Travel reminder generation for the supervised notification worker. These are in-app only:
// Travel reminder email cadence and recipients are not yet approved, so email is deferred. Each
// reminder is deduplicated by a per-day stable event key against Notification's (userId, eventKey)
// unique constraint, so retries and concurrent/repeated worker runs never duplicate a reminder.
// Each person gets at most one reminder of each kind per day, listing the bookings concerned.
// Recipient access and the item's unresolved condition are re-checked at generation time; resolved
// items and recipients who have lost access are skipped. Messages carry no amounts or traveler PII.

export const TRAVEL_REMINDER_CATEGORY = "travel_reminders";
const TRAVEL_ACCESS_KEYS = ["travel:access", "travel:draft"];

// Recipient must still be active and still hold a Travel read capability, directly or through a role.
const accessibleCreator: Prisma.UserWhereInput = {
  isActive: true,
  OR: [
    { permissions: { some: { permission: { key: { in: TRAVEL_ACCESS_KEYS } } } } },
    { roles: { some: { role: { permissions: { some: { permission: { key: { in: TRAVEL_ACCESS_KEYS } } } } } } } },
  ],
};

async function insertReminder(userId: string, eventKey: string, title: string, message: string): Promise<number> {
  const result = await db.notification.createMany({
    data: [{ userId, eventKey, category: TRAVEL_REMINDER_CATEGORY, title, message, href: "/travel/bookings" }],
    skipDuplicates: true,
  });
  return result.count;
}

const LISTED = 5;

/** One reminder per person per kind per day, listing the bookings concerned, rather than one per booking. */
async function remindEachOwner(
  kind: string,
  items: Array<{ ownerId: string; label: string }>,
  dayKey: string,
  title: (count: number) => string,
  message: (count: number, labels: string) => string,
): Promise<number> {
  const byOwner = new Map<string, string[]>();
  for (const item of items) byOwner.set(item.ownerId, [...(byOwner.get(item.ownerId) ?? []), item.label]);
  let queued = 0;
  for (const [ownerId, labels] of byOwner) {
    const unique = [...new Set(labels)];
    const shown = unique.slice(0, LISTED).join(", ") + (unique.length > LISTED ? ` and ${unique.length - LISTED} more` : "");
    queued += await insertReminder(ownerId, `travel:${kind}:${ownerId}:${dayKey}`, title(unique.length), message(unique.length, shown));
  }
  return queued;
}

export async function generateTravelReminders(now = new Date()): Promise<number> {
  const dayKey = now.toISOString().slice(0, 10);
  let queued = 0;
  const label = (bookingNumber: string | null) => bookingNumber ?? "a booking without a number";

  // Bookings missing an invoice.
  const missingInvoice = await db.travelBooking.findMany({
    where: { status: { not: TravelBookingStatus.CANCELLED }, documents: { none: { kind: "INVOICE" } }, createdBy: accessibleCreator },
    select: { bookingNumber: true, createdById: true },
    take: 2000,
  });
  queued += await remindEachOwner("invoice", missingInvoice.map((booking) => ({ ownerId: booking.createdById, label: label(booking.bookingNumber) })), dayKey,
    (count) => count === 1 ? "Travel booking missing an invoice" : `${count} travel bookings missing an invoice`,
    (count, labels) => `${count === 1 ? "This booking has" : "These bookings have"} no invoice attached: ${labels}.`);

  // Finalized bookings with at least one unbilled traveler expense.
  const pendingBilling = await db.travelBooking.findMany({
    where: { status: TravelBookingStatus.FINALIZED, expenses: { some: { billingStatus: "NOT_BILLED" } }, createdBy: accessibleCreator },
    select: { bookingNumber: true, createdById: true },
    take: 2000,
  });
  queued += await remindEachOwner("billing", pendingBilling.map((booking) => ({ ownerId: booking.createdById, label: label(booking.bookingNumber) })), dayKey,
    (count) => count === 1 ? "Travel billing pending" : `Travel billing pending on ${count} bookings`,
    (count, labels) => `Traveler expenses are awaiting billing on ${count === 1 ? "this booking" : "these bookings"}: ${labels}.`);

  // Outstanding (not fully received) refunds on non-cancelled bookings.
  const outstandingRefunds = await db.travelRefund.findMany({
    where: { status: { not: TravelRefundStatus.RECEIVED }, booking: { status: { not: TravelBookingStatus.CANCELLED }, createdBy: accessibleCreator } },
    select: { booking: { select: { bookingNumber: true, createdById: true } } },
    take: 2000,
  });
  queued += await remindEachOwner("refund", outstandingRefunds.map((refund) => ({ ownerId: refund.booking.createdById, label: label(refund.booking.bookingNumber) })), dayKey,
    (count) => count === 1 ? "Travel refund outstanding" : `${count} travel refunds outstanding`,
    (count, labels) => `An expected refund has not been fully received on: ${labels}.`);

  return queued;
}
