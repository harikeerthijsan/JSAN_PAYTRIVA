import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { queueNotification } from "@/lib/notifications";

/**
 * In-app (and, when email is configured, email) alerts for important changes that are not part
 * of the payment approval workflow: account security, payment corrections, approval matrix,
 * travel bookings and settings. Alerts are sent after the change is saved and never block it.
 */

export type ChangeAlert = {
  /** Users to alert. Duplicates, the actor and inactive accounts are skipped automatically. */
  recipients: Iterable<string | null | undefined>;
  /** The person who made the change; they are not alerted about their own action. */
  actorId?: string | null;
  /** Account alerts go to the user even when they made the change themselves (e.g. password changed). */
  includeActor?: boolean;
  category: "account_security" | "change_alerts";
  title: string;
  message: string;
  href?: string | null;
  requestId?: string | null;
  /** Short label for the event, used to build a unique notification key. */
  event: string;
};

/** Active users who hold a permission through their role or a direct grant. */
export async function usersWithPermission(permissionKey: string): Promise<string[]> {
  const users = await db.user.findMany({
    where: {
      isActive: true,
      OR: [
        { roles: { some: { role: { permissions: { some: { permission: { key: permissionKey } } } } } } },
        { permissions: { some: { permission: { key: permissionKey } } } },
      ],
    },
    select: { id: true },
  });
  return users.map((user) => user.id);
}

export async function usersWithRole(roleKey: string): Promise<string[]> {
  const users = await db.user.findMany({
    where: { isActive: true, roles: { some: { role: { key: roleKey } } } },
    select: { id: true },
  });
  return users.map((user) => user.id);
}

export async function sendChangeAlert(alert: ChangeAlert): Promise<void> {
  try {
    const recipients = [...new Set([...alert.recipients].filter((id): id is string => Boolean(id)))]
      .filter((id) => alert.includeActor || id !== alert.actorId);
    if (!recipients.length) return;
    const eventKey = `change:${alert.event}:${randomUUID()}`;
    await db.$transaction(async (tx) => {
      for (const userId of recipients) {
        await queueNotification(tx, {
          userId,
          requestId: alert.requestId ?? null,
          eventKey,
          category: alert.category,
          title: alert.title,
          message: alert.message,
          href: alert.href ?? null,
        });
      }
    });
  } catch (error) {
    console.error("Unable to send a change alert.", alert.event, error instanceof Error ? error.message : error);
  }
}
