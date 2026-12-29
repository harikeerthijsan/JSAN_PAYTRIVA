import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, jsonError } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/auth";
import { auditContext, recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/security";

const schema = z.object({ roleKey: z.string().min(1).max(80) });

export async function POST(request: Request) {
  const access = await requireUser({ allowRoleSelection: true });
  if ("response" in access) return access.response;
  const input = schema.safeParse(await request.json().catch(() => null));
  if (!input.success) return jsonError("Select an assigned role.", 400);
  if (!access.user.availableRoles.some((role) => role.key === input.data.roleKey)) return jsonError("That role is not assigned to your account.", 403);
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return jsonError("Authentication required.", 401);
  const result = await db.$transaction(async (tx) => {
    const assigned = await tx.userRole.findFirst({ where: { userId: access.user.id, role: { key: input.data.roleKey } }, select: { userId: true } });
    if (!assigned) return false;
    const changed = await tx.authSession.updateMany({ where: { userId: access.user.id, tokenHash: hashToken(token), expiresAt: { gt: new Date() } }, data: { activeRoleKey: input.data.roleKey } });
    if (changed.count !== 1) return false;
    await recordAudit(tx, { actorId: access.user.id, actorName: access.user.fullName, action: "SESSION_ROLE_SELECTED", entityType: "AUTH", entityId: access.user.id, newValue: { roleKey: input.data.roleKey }, ...auditContext(request) });
    return true;
  });
  if (!result) return jsonError("Your session or role changed. Please sign in again.", 409);
  return NextResponse.json({ success: true });
}
