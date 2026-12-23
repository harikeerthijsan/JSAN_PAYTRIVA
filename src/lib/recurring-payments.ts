import "server-only";
import { PaymentStatus } from "@/generated/prisma/client";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { queueNotification } from "@/lib/notifications";
import { newTransactionId } from "@/lib/payment-requests";
import { frequencyLabel, nextRunDate } from "@/lib/recurring-schedule";

const BATCH_SIZE = 50;

/**
 * Creates the pre-filled drafts for recurring payments that are due. Each draft copies the vendor,
 * description, billing entity, amounts and allocation of the original request; the invoice number,
 * dates and invoice file are left for the owner to complete before submitting it for approval.
 */
export async function runRecurringPayments(now = new Date()): Promise<number> {
  const due = await db.recurringPayment.findMany({
    where: { isActive: true, nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: BATCH_SIZE,
    select: { id: true },
  });
  let created = 0;
  for (const { id } of due) {
    try {
      if (await createRecurringDraft(id, now)) created += 1;
    } catch (error) {
      console.error("Unable to create a recurring payment draft.", id, error instanceof Error ? error.message : error);
    }
  }
  return created;
}

async function createRecurringDraft(scheduleId: string, now: Date): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const schedule = await tx.recurringPayment.findUnique({
      where: { id: scheduleId },
      include: {
        owner: {
          select: {
            id: true, fullName: true, isActive: true,
            roles: { select: { role: { select: { permissions: { select: { permission: { select: { key: true } } } } } } } },
            permissions: { select: { permission: { select: { key: true } } } },
          },
        },
        sourceRequest: {
          select: {
            transactionId: true, status: true, vendorName: true, description: true, billToEntityId: true, billFrom: true,
            currencyCode: true, invoiceAmount: true, taxAmount: true, costCenterId: true, projectId: true,
            billToEntity: { select: { isActive: true } }, costCenter: { select: { isActive: true } }, project: { select: { isActive: true } },
          },
        },
      },
    });
    if (!schedule || !schedule.isActive || schedule.nextRunAt > now) return false;

    const ownerPermissions = new Set([
      ...schedule.owner.roles.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.key)),
      ...schedule.owner.permissions.map(({ permission }) => permission.key),
    ]);
    // Claim this run first, so a second instance cannot create the same draft. After downtime, skip
    // the missed dates so only one draft is created rather than one per missed period.
    let next = nextRunDate(schedule.nextRunAt, schedule.frequency, schedule.dayOfMonth);
    while (next <= now) next = nextRunDate(next, schedule.frequency, schedule.dayOfMonth);
    // A rejected or cancelled original stops repeating; so does an owner who left or lost access.
    const sourceStillValid = schedule.sourceRequest.status !== PaymentStatus.REJECTED && schedule.sourceRequest.status !== PaymentStatus.CANCELLED;
    const stillAllowed = schedule.owner.isActive && ownerPermissions.has("payments:create") && sourceStillValid;
    const claimed = await tx.recurringPayment.updateMany({
      where: { id: schedule.id, isActive: true, nextRunAt: schedule.nextRunAt },
      data: stillAllowed ? { nextRunAt: next, lastRunAt: now } : { isActive: false },
    });
    if (claimed.count !== 1 || !stillAllowed) return false;

    const source = schedule.sourceRequest;
    const draft = await tx.paymentRequest.create({
      data: {
        transactionId: newTransactionId(),
        requestorId: schedule.ownerId,
        status: PaymentStatus.DRAFT,
        vendorName: source.vendorName,
        description: source.description,
        // Master data that has since been switched off is left blank for the owner to choose again.
        billToEntityId: source.billToEntity?.isActive ? source.billToEntityId : null,
        billFrom: source.billFrom,
        currencyCode: source.currencyCode,
        invoiceAmount: source.invoiceAmount,
        taxAmount: source.taxAmount,
        costCenterId: source.costCenter?.isActive ? source.costCenterId : null,
        projectId: source.project?.isActive ? source.projectId : null,
        history: {
          create: {
            actorId: schedule.ownerId,
            action: "DRAFT_CREATED",
            toStatus: PaymentStatus.DRAFT,
            description: `Draft created automatically from recurring payment ${source.transactionId}.`,
          },
        },
      },
      select: { id: true, transactionId: true },
    });
    await tx.recurringPayment.update({ where: { id: schedule.id }, data: { lastRequestId: draft.id } });
    await recordAudit(tx, {
      actorId: null,
      actorName: "PAYTRIVA scheduler",
      action: "RECURRING_PAYMENT_DRAFT_CREATED",
      entityType: "PAYMENT_REQUEST",
      entityId: draft.id,
      summary: `Recurring payment draft ${draft.transactionId} created from ${source.transactionId}.`,
      newValue: { sourceTransactionId: source.transactionId, nextRunAt: next.toISOString() },
    });
    await queueNotification(tx, {
      userId: schedule.ownerId,
      requestId: draft.id,
      eventKey: `recurring:${schedule.id}:${schedule.nextRunAt.toISOString().slice(0, 10)}`,
      category: "recurring_payments",
      title: "Recurring payment draft ready",
      message: `A new draft for ${source.vendorName ?? "your recurring payment"} (repeats ${frequencyLabel(schedule.frequency)}) is ready. Add the invoice number, dates and invoice file, then submit it for approval.`,
      href: `/payment-requests/${draft.id}/edit`,
    });
    return true;
  });
}
