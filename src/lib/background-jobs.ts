import "server-only";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { runNotificationJobs } from "@/lib/notification-worker";
import { duplicateInvoiceKey } from "@/lib/payment-calculations";
import { runRecurringPayments } from "@/lib/recurring-payments";

/**
 * Background jobs (approval reminders, payment-due alerts, travel reminders, email delivery and
 * housekeeping) run inside the web server, so no separate worker service is needed. A database
 * lease makes sure only one app instance runs each cycle, even when several are deployed or the
 * standalone worker (`npm run notifications:worker`) is also running.
 */

const NOTIFICATION_INTERVAL_MS = 30_000;
const NOTIFICATION_LEASE_MS = 5 * 60_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
const holder = `${hostname()}:${process.pid}:${randomBytes(4).toString("hex")}`;

/** Takes the named lease if it is free or already ours. Returns true when this instance holds it. */
export async function acquireJobLease(name: string, durationMs: number): Promise<boolean> {
  const until = new Date(Date.now() + durationMs);
  const rows = await db.$queryRaw<{ name: string }[]>`
    INSERT INTO "JobLease" ("name", "holder", "lockedUntil", "updatedAt")
    VALUES (${name}, ${holder}, ${until}, NOW())
    ON CONFLICT ("name") DO UPDATE
      SET "holder" = EXCLUDED."holder", "lockedUntil" = EXCLUDED."lockedUntil", "updatedAt" = NOW()
      WHERE "JobLease"."lockedUntil" < NOW() OR "JobLease"."holder" = EXCLUDED."holder"
    RETURNING "name"`;
  return rows.length > 0;
}

async function releaseJobLease(name: string): Promise<void> {
  await db.jobLease.updateMany({ where: { name, holder }, data: { lockedUntil: new Date(), lastRunAt: new Date() } });
}

/** One notification cycle, skipped when another instance is already running it. */
export async function runNotificationCycle(now = new Date()) {
  if (!await acquireJobLease("notifications", NOTIFICATION_LEASE_MS)) return null;
  try {
    // Recurring drafts first, so their notifications go out in the same cycle.
    const recurringDrafts = await runRecurringPayments(now);
    return { ...await runNotificationJobs(now), recurringDrafts };
  } finally {
    await releaseJobLease("notifications").catch(() => undefined);
  }
}

/** Removes expired sign-in data so these tables do not grow forever. */
export async function runCleanup(now = new Date()) {
  const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
  const [sessions, tokens, throttles] = await Promise.all([
    db.authSession.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.accountToken.deleteMany({ where: { OR: [{ expiresAt: { lt: monthAgo } }, { usedAt: { lt: monthAgo } }] } }),
    db.loginThrottle.deleteMany({ where: { updatedAt: { lt: dayAgo }, OR: [{ blockedUntil: null }, { blockedUntil: { lt: now } }] } }),
  ]);
  return { sessions: sessions.count, tokens: tokens.count, throttles: throttles.count };
}

/** Hourly cleanup shared across instances: the lease is kept for the hour instead of released. */
async function runCleanupCycle() {
  if (!await acquireJobLease("cleanup", CLEANUP_INTERVAL_MS)) return null;
  return runCleanup();
}

const DUPLICATE_KEY_PREFIX = "v2\u001f";

/**
 * One-time upgrade of stored duplicate-invoice keys to the normalized v2 format (vendor spelling
 * and invoice formatting variants). Lookups also check the old format, so this only tidies data.
 * Keys that would collide with another request are left unchanged and still block duplicates.
 */
export async function runDuplicateKeyBackfill(): Promise<{ updated: number; skipped: number } | null> {
  if (!await acquireJobLease("backfill:duplicate-key-v2", 10 * 60_000)) return null;
  let updated = 0;
  let skipped = 0;
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.paymentRequest.findMany({
      where: { duplicateKey: { not: null }, NOT: { duplicateKey: { startsWith: DUPLICATE_KEY_PREFIX } }, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, vendorName: true, invoiceNumber: true, invoiceAmount: true },
      orderBy: { id: "asc" },
      take: 200,
    });
    if (!rows.length) break;
    for (const row of rows) {
      if (!row.vendorName || !row.invoiceNumber || !row.invoiceAmount) { skipped += 1; continue; }
      try {
        await db.paymentRequest.update({
          where: { id: row.id },
          data: { duplicateKey: duplicateInvoiceKey(row.vendorName, row.invoiceNumber, row.invoiceAmount.toString()) },
        });
        updated += 1;
      } catch {
        skipped += 1;
      }
    }
    cursor = rows[rows.length - 1].id;
  }
  // Done: hold the lease for a century so it never runs again.
  await db.jobLease.updateMany({
    where: { name: "backfill:duplicate-key-v2", holder },
    data: { lockedUntil: new Date(Date.now() + 100 * 365 * 24 * 60 * 60_000), lastRunAt: new Date() },
  });
  return { updated, skipped };
}

export function backgroundJobsEnabled(): boolean {
  const setting = (process.env.BACKGROUND_JOBS ?? "").trim().toLowerCase();
  if (setting === "disabled" || setting === "off" || setting === "false") return false;
  if (setting === "enabled" || setting === "on" || setting === "true") return true;
  return process.env.NODE_ENV === "production";
}

const globalJobs = globalThis as unknown as { paytrivaJobsStarted?: boolean };

export function startBackgroundJobs(): void {
  if (globalJobs.paytrivaJobsStarted) return;
  globalJobs.paytrivaJobsStarted = true;
  console.info("PAYTRIVA background jobs started.");

  let notificationsRunning = false;
  const notificationTick = async () => {
    if (notificationsRunning) return;
    notificationsRunning = true;
    try {
      const result = await runNotificationCycle();
      if (result && (result.recurringDrafts || result.reminders || result.paymentEvents || result.travelReminders || result.email.sent || result.email.failed)) {
        console.info("PAYTRIVA background jobs completed a notification cycle.", result);
      }
    } catch (error) {
      console.error("PAYTRIVA notification cycle failed.", error instanceof Error ? error.message : error);
    } finally {
      notificationsRunning = false;
    }
  };
  const cleanupTick = async () => {
    try {
      const result = await runCleanupCycle();
      if (result && (result.sessions || result.tokens || result.throttles)) console.info("PAYTRIVA cleanup removed expired records.", result);
    } catch (error) {
      console.error("PAYTRIVA cleanup failed.", error instanceof Error ? error.message : error);
    }
  };

  // First run shortly after start-up so the server is ready to serve requests first.
  setTimeout(() => {
    void notificationTick();
    void cleanupTick();
    void runDuplicateKeyBackfill()
      .then((result) => { if (result && (result.updated || result.skipped)) console.info("PAYTRIVA upgraded duplicate-invoice keys.", result); })
      .catch((error: unknown) => console.error("PAYTRIVA duplicate-key upgrade failed.", error instanceof Error ? error.message : error));
  }, 15_000).unref();
  setInterval(() => { void notificationTick(); }, NOTIFICATION_INTERVAL_MS).unref();
  setInterval(() => { void cleanupTick(); }, CLEANUP_INTERVAL_MS).unref();
}
