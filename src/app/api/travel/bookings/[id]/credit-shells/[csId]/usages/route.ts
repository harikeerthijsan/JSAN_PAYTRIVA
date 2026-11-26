import { NextResponse } from "next/server";
import { Prisma, TravelCreditShellStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, creditShellUsageSchema, creditShellUsedTotal, serializeCreditShell, dateOrNull } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; csId: string }> };

// Record usage of a credit shell and recompute its status. Usage cannot exceed the issued amount.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = creditShellUsageSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id, csId } = await context.params;

  const { ip, userAgent } = auditContext(request);
  const result = await db.$transaction(async (tx) => {
    const shell = await tx.travelCreditShell.findUnique({ where: { id: csId }, include: { usages: true, booking: { select: { id: true, createdById: true } } } });
    if (!shell || shell.bookingId !== id || shell.booking.createdById !== access.user.id) return { error: jsonError("Credit shell not found.", 404) };
    if (parsed.data.currencyCode.toUpperCase() !== shell.currencyCode.toUpperCase()) return { error: jsonError("Usage currency must match the credit shell currency.", 422) };
    const used = creditShellUsedTotal(shell.usages).plus(new Prisma.Decimal(parsed.data.amount));
    if (used.greaterThan(shell.amount)) return { error: jsonError("Usage exceeds the credit shell balance.", 422) };
    await tx.travelCreditShellUsage.create({
      data: { creditShellId: csId, amount: new Prisma.Decimal(parsed.data.amount), usedDate: dateOrNull(parsed.data.usedDate || undefined), reference: parsed.data.reference?.trim() || null, createdById: access.user.id },
    });
    const status = used.greaterThanOrEqualTo(shell.amount) ? TravelCreditShellStatus.USED : TravelCreditShellStatus.PARTIALLY_USED;
    const updated = await tx.travelCreditShell.update({ where: { id: csId }, data: { status }, include: { usages: true } });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_CREDIT_SHELL_USED",
      entityType: "TRAVEL_CREDIT_SHELL", entityId: csId, newValue: { usedTotal: used.toString(), status }, ip, userAgent,
    });
    return { updated };
  });
  if ("error" in result) return result.error;
  return NextResponse.json(serializeCreditShell(result.updated), { status: 201 });
}
