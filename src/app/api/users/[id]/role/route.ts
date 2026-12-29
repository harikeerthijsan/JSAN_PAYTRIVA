import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { sendChangeAlert, usersWithPermission } from "@/lib/change-alerts";
import { db } from "@/lib/db";
import { z } from "zod";

const roleKey = z.enum(["REQUESTOR", "ACCOUNTS_PAYABLE", "APPROVER", "TRAVEL_DESK", "EXPENSE_TEAM"]);
const roleSchema = z.union([z.object({ roleKeys: z.array(roleKey).min(1).max(5) }), z.object({ roleKey })]);

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const access = await requirePermission("users:assign_role");
  if ("response" in access) return access.response;
  const parsed = roleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Select at least one valid role." }, { status: 400 });
  if ("roleKeys" in parsed.data && !access.user.permissions.includes("platform:admin")) return NextResponse.json({ error: "Only a platform administrator may manage multiple roles." }, { status: 403 });
  const requested = [...new Set("roleKeys" in parsed.data ? parsed.data.roleKeys : [parsed.data.roleKey])];
  const { id } = await context.params;
  if (id === access.user.id) return NextResponse.json({ error: "You cannot change your own roles." }, { status: 400 });
  const target = await db.user.findUnique({ where: { id }, select: { id: true, fullName: true, roles: { select: { role: { select: { key: true } } } }, permissions: { where: { permission: { key: "platform:admin" } }, select: { userId: true } } } });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });
  if (target.roles.length > 1 && !access.user.permissions.includes("platform:admin")) return NextResponse.json({ error: "Only a platform administrator may change a multi-role account." }, { status: 403 });
  if (target.permissions.length && !access.user.permissions.includes("platform:admin")) return NextResponse.json({ error: "Only a platform administrator may change this account's roles." }, { status: 403 });
  const roles = await db.role.findMany({ where: { key: { in: requested } }, select: { id: true, key: true } });
  if (roles.length !== requested.length) return NextResponse.json({ error: "One or more selected roles are unavailable." }, { status: 400 });
  const before = target.roles.map(({ role }) => role.key).sort();
  const after = [...requested].sort();
  if (JSON.stringify(before) === JSON.stringify(after)) return NextResponse.json({ success: true });
  await db.$transaction(async (tx) => {
    await tx.userRole.deleteMany({ where: { userId: id, role: { key: { notIn: after } } } });
    await tx.userRole.createMany({ data: roles.map((role) => ({ userId: id, roleId: role.id, assignedById: access.user.id })), skipDuplicates: true });
    await recordAudit(tx, { actorId: access.user.id, actorName: access.user.fullName, action: "USER_ROLES_CHANGED", entityType: "USER", entityId: id, previousValue: { roleKeys: before }, newValue: { roleKeys: after }, ...auditContext(request) });
  });
  await sendChangeAlert({ recipients: [id], actorId: access.user.id, category: "account_security", event: "role-changed", title: "Your roles were changed", message: `${access.user.fullName} changed your PAYTRIVA roles. Sign in again to choose an assigned role.`, href: "/dashboard" });
  await sendChangeAlert({ recipients: await usersWithPermission("users:assign_role"), actorId: access.user.id, category: "account_security", event: "role-changed-admins", title: "Employee roles changed", message: `${access.user.fullName} changed ${target.fullName}'s roles.`, href: "/users" });
  return NextResponse.json({ success: true });
}
