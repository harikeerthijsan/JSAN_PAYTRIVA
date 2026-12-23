import { NextRequest, NextResponse } from "next/server";
import { requirePermission, validationError } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { profileSchema } from "@/lib/validation";

export async function GET() {
  const access = await requirePermission("profile:read");
  if ("response" in access) return access.response;
  return NextResponse.json({ user: access.user });
}

export async function PATCH(request: NextRequest) {
  const access = await requirePermission("profile:write");
  if ("response" in access) return access.response;
  const body: unknown = await request.json().catch(() => null);
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) return validationError();
  const { ip, userAgent } = auditContext(request);
  const user = await db.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: access.user.id },
      data: { fullName: parsed.data.fullName, timeZone: parsed.data.timeZone },
    });
    if (access.user.fullName !== updated.fullName || access.user.timeZone !== updated.timeZone) {
      await recordAudit(tx, {
        actorId: access.user.id, actorName: updated.fullName, action: "PROFILE_UPDATED", entityType: "USER", entityId: access.user.id,
        previousValue: { fullName: access.user.fullName, timeZone: access.user.timeZone },
        newValue: { fullName: updated.fullName, timeZone: updated.timeZone },
        ip, userAgent,
      });
    }
    return updated;
  });
  return NextResponse.json({
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      timeZone: user.timeZone,
    },
  });
}
