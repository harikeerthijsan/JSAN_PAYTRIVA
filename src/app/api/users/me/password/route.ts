import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { jsonError, requirePermission } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/auth";
import { auditContext, recordAudit, recordAuditSafe } from "@/lib/audit";
import { sendChangeAlert } from "@/lib/change-alerts";
import { db } from "@/lib/db";
import { createThrottleKey, hashToken } from "@/lib/security";
import { changePasswordSchema } from "@/lib/validation";

const maxAttempts = 5;
const lockoutMs = 15 * 60 * 1000;

/**
 * Signed-in employees change their own password. The current password is required, wrong
 * attempts are rate-limited, and every other session for the account is signed out.
 */
export async function POST(request: NextRequest) {
  const access = await requirePermission("profile:write", { allowPendingPasswordChange: true });
  if ("response" in access) return access.response;
  const body: unknown = await request.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    const newPasswordIssue = parsed.error.issues.find((issue) => issue.path[0] === "newPassword");
    return jsonError(newPasswordIssue?.message ?? "Enter your current password and a new password.", 400);
  }
  const { currentPassword, newPassword } = parsed.data;
  if (currentPassword === newPassword) return jsonError("Choose a new password that is different from your current one.", 400);

  const { ip, userAgent } = auditContext(request);
  const key = createThrottleKey(access.user.id, "change-password");
  const now = new Date();
  const throttle = await db.loginThrottle.findUnique({ where: { key } });
  if (throttle?.blockedUntil && throttle.blockedUntil > now) {
    return jsonError("Too many incorrect attempts. Try again in 15 minutes.", 429);
  }

  const user = await db.user.findUnique({ where: { id: access.user.id }, select: { passwordHash: true } });
  const matches = Boolean(user?.passwordHash) && await bcrypt.compare(currentPassword, user!.passwordHash!);
  if (!matches) {
    const expiredWindow = !throttle || now.getTime() - throttle.windowStarted.getTime() > lockoutMs;
    const updated = await db.loginThrottle.upsert({
      where: { key },
      create: { key, attempts: 1, windowStarted: now },
      update: expiredWindow ? { attempts: 1, windowStarted: now, blockedUntil: null } : { attempts: { increment: 1 } },
    });
    if (updated.attempts >= maxAttempts) {
      await db.loginThrottle.update({ where: { key }, data: { blockedUntil: new Date(now.getTime() + lockoutMs) } });
    }
    await recordAuditSafe({
      actorId: access.user.id, actorName: access.user.fullName, action: "PASSWORD_CHANGE_FAILED",
      entityType: "USER", entityId: access.user.id, summary: "Incorrect current password entered.", ip, userAgent,
    });
    return jsonError("Your current password is incorrect.", 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  const sessionToken = (await cookies()).get(SESSION_COOKIE)?.value;
  const currentSessionHash = sessionToken ? hashToken(sessionToken) : "";
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: access.user.id }, data: { passwordHash, mustChangePassword: false } });
    // Keep this browser signed in; sign the account out everywhere else.
    await tx.authSession.deleteMany({ where: { userId: access.user.id, tokenHash: { not: currentSessionHash } } });
    // Any outstanding reset links for the old password are no longer needed.
    await tx.accountToken.updateMany({
      where: { userId: access.user.id, purpose: "PASSWORD_RESET", usedAt: null },
      data: { usedAt: now },
    });
    await tx.loginThrottle.deleteMany({ where: { key } });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "PASSWORD_CHANGED",
      entityType: "USER", entityId: access.user.id, summary: "Employee changed their own password.",
      newValue: { passwordChangedAt: now.toISOString() }, ip, userAgent,
    });
  });
  // Security notice, so the employee learns about a change they did not make themselves.
  await sendChangeAlert({
    recipients: [access.user.id], actorId: access.user.id, includeActor: true, category: "account_security", event: "password-changed",
    title: "Your password was changed",
    message: "The password for your PAYTRIVA account was changed and other devices were signed out. If you did not do this, contact your administrator immediately.",
    href: "/profile",
  });
  return NextResponse.json({ message: "Your password has been changed. Other devices have been signed out." });
}
