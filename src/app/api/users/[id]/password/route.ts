import bcrypt from "bcryptjs";
import { NextRequest, NextResponse } from "next/server";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { sendChangeAlert, usersWithPermission } from "@/lib/change-alerts";
import { db } from "@/lib/db";
import { createThrottleKey } from "@/lib/security";
import { adminResetPasswordSchema } from "@/lib/validation";

/**
 * An account administrator sets a temporary password for an employee who cannot sign in. The
 * employee is signed out everywhere and must choose their own password at their next sign-in.
 * Only a platform administrator may reset a platform administrator's password, and nobody resets
 * their own password here (they use My profile instead).
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const access = await requirePermission("users:activate");
  if ("response" in access) return access.response;
  const body: unknown = await request.json().catch(() => null);
  const parsed = adminResetPasswordSchema.safeParse(body);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Enter a valid temporary password.", 400);

  const { id } = await context.params;
  if (id === access.user.id) return jsonError("Change your own password from My profile.", 400);
  const target = await db.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      fullName: true,
      isActive: true,
      permissions: { where: { permission: { key: "platform:admin" } }, select: { userId: true } },
    },
  });
  if (!target) return jsonError("User not found.", 404);
  if (target.permissions.length && !access.user.permissions.includes("platform:admin")) {
    return jsonError("Only a platform administrator may reset this account's password.", 403);
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const now = new Date();
  const { ip, userAgent } = auditContext(request);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true } });
    // Sign the employee out everywhere and invalidate any outstanding reset links.
    await tx.authSession.deleteMany({ where: { userId: id } });
    await tx.accountToken.updateMany({ where: { userId: id, purpose: "PASSWORD_RESET", usedAt: null }, data: { usedAt: now } });
    // Clear a sign-in lockout so the employee can use the temporary password straight away.
    await tx.loginThrottle.deleteMany({ where: { key: createThrottleKey(target.email, "account") } });
    await recordAudit(tx, {
      actorId: access.user.id,
      actorName: access.user.fullName,
      action: "PASSWORD_RESET_BY_ADMIN",
      entityType: "USER",
      entityId: id,
      summary: `Temporary password set for ${target.fullName}; password change required at next sign-in.`,
      newValue: { passwordResetAt: now.toISOString(), mustChangePassword: true },
      ip,
      userAgent,
    });
  });

  await sendChangeAlert({
    recipients: [id], actorId: access.user.id, category: "account_security", event: "password-reset-by-admin",
    title: "Your password was reset by an administrator",
    message: `${access.user.fullName} reset your PAYTRIVA password. Use the temporary password they give you; you will be asked to choose a new one when you sign in. If you did not expect this, contact your administrator.`,
    href: "/profile",
  });
  await sendChangeAlert({
    recipients: await usersWithPermission("users:activate"), actorId: access.user.id, category: "account_security", event: "password-reset-by-admin-admins",
    title: "Employee password reset",
    message: `${access.user.fullName} reset the password for ${target.fullName} (${target.email}).`,
    href: "/users",
  });

  return NextResponse.json({
    message: target.isActive
      ? `${target.fullName}'s password was reset. They have been signed out and must choose a new password when they sign in.`
      : `${target.fullName}'s password was reset, but the account is deactivated. Activate it before they can sign in.`,
  });
}
