import { NextResponse } from "next/server";
import { z } from "zod";
import { PaymentStatus } from "@/generated/prisma/client";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { RECURRING_FREQUENCIES, firstRunDate } from "@/lib/recurring-schedule";

type RouteContext = { params: Promise<{ id: string }> };

// Requests that were never submitted, or were rejected or cancelled, cannot be repeated.
const NOT_REPEATABLE: PaymentStatus[] = [PaymentStatus.DRAFT, PaymentStatus.REJECTED, PaymentStatus.CANCELLED];

const scheduleSchema = z.object({
  frequency: z.enum(RECURRING_FREQUENCIES),
  dayOfMonth: z.number().int().min(1).max(31),
});

function serialize(schedule: { frequency: string; dayOfMonth: number; nextRunAt: Date; isActive: boolean; lastRunAt: Date | null; lastRequestId: string | null } | null) {
  if (!schedule) return null;
  return {
    frequency: schedule.frequency,
    dayOfMonth: schedule.dayOfMonth,
    nextRunAt: schedule.nextRunAt.toISOString().slice(0, 10),
    isActive: schedule.isActive,
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    lastRequestId: schedule.lastRequestId,
  };
}

/** Only the requestor who owns a submitted request may make it recurring. */
async function loadOwnedRequest(id: string, userId: string) {
  const item = await db.paymentRequest.findUnique({
    where: { id },
    select: { id: true, transactionId: true, requestorId: true, status: true, recurringSchedule: true },
  });
  if (!item || item.requestorId !== userId) return null;
  return item;
}

export async function GET(_request: Request, context: RouteContext) {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  const item = await loadOwnedRequest(id, auth.user.id);
  if (!item) return jsonError("Payment request not found.", 404);
  return NextResponse.json({ schedule: serialize(item.recurringSchedule), eligible: !NOT_REPEATABLE.includes(item.status) });
}

export async function PUT(request: Request, context: RouteContext) {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  const parsed = scheduleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose how often the payment repeats and a day of the month between 1 and 31.", 400);
  const { id } = await context.params;
  const item = await loadOwnedRequest(id, auth.user.id);
  if (!item) return jsonError("Payment request not found.", 404);
  if (NOT_REPEATABLE.includes(item.status)) return jsonError("Only a submitted request that was not rejected or cancelled can be made recurring.", 409);

  const nextRunAt = firstRunDate(new Date(), parsed.data.dayOfMonth);
  const { ip, userAgent } = auditContext(request);
  const schedule = await db.$transaction(async (tx) => {
    const saved = await tx.recurringPayment.upsert({
      where: { sourceRequestId: id },
      create: { ownerId: auth.user.id, sourceRequestId: id, frequency: parsed.data.frequency, dayOfMonth: parsed.data.dayOfMonth, nextRunAt },
      update: { frequency: parsed.data.frequency, dayOfMonth: parsed.data.dayOfMonth, nextRunAt, isActive: true },
    });
    await recordAudit(tx, {
      actorId: auth.user.id, actorName: auth.user.fullName, action: "RECURRING_PAYMENT_SCHEDULED",
      entityType: "PAYMENT_REQUEST", entityId: id,
      summary: `${item.transactionId} repeats ${parsed.data.frequency.toLowerCase()} on day ${parsed.data.dayOfMonth}.`,
      previousValue: serialize(item.recurringSchedule), newValue: serialize(saved), ip, userAgent,
    });
    return saved;
  });
  return NextResponse.json({ schedule: serialize(schedule), eligible: true });
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  const { id } = await context.params;
  const item = await loadOwnedRequest(id, auth.user.id);
  if (!item) return jsonError("Payment request not found.", 404);
  if (!item.recurringSchedule?.isActive) return NextResponse.json({ schedule: serialize(item.recurringSchedule), eligible: !NOT_REPEATABLE.includes(item.status) });
  const { ip, userAgent } = auditContext(request);
  const schedule = await db.$transaction(async (tx) => {
    const saved = await tx.recurringPayment.update({ where: { sourceRequestId: id }, data: { isActive: false } });
    await recordAudit(tx, {
      actorId: auth.user.id, actorName: auth.user.fullName, action: "RECURRING_PAYMENT_STOPPED",
      entityType: "PAYMENT_REQUEST", entityId: id, summary: `${item.transactionId} no longer repeats.`,
      previousValue: serialize(item.recurringSchedule), newValue: serialize(saved), ip, userAgent,
    });
    return saved;
  });
  return NextResponse.json({ schedule: serialize(schedule), eligible: true });
}
