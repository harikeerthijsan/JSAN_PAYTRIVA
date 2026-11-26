import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE, creditShellSchema, serializeCreditShell, dateOrNull } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; expenseId: string }> };

// Record a supplier credit shell, tracked separately from cash refunds. Settlement/accounting rules
// are pending (DR-F3/F4); issuance and usage are recorded as tracked data without auto-settlement.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = creditShellSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id, expenseId } = await context.params;

  const expense = await db.travelExpense.findUnique({ where: { id: expenseId }, include: { booking: { select: { id: true, createdById: true } } } });
  if (!expense || expense.bookingId !== id || expense.booking.createdById !== access.user.id) return jsonError("Traveler expense not found.", 404);

  const { ip, userAgent } = auditContext(request);
  const shell = await db.$transaction(async (tx) => {
    const created = await tx.travelCreditShell.create({
      data: {
        bookingId: id,
        expenseId,
        supplierReference: parsed.data.supplierReference?.trim() || null,
        amount: new Prisma.Decimal(parsed.data.amount),
        currencyCode: parsed.data.currencyCode.toUpperCase(),
        expiryDate: dateOrNull(parsed.data.expiryDate || undefined),
        createdById: access.user.id,
      },
      include: { usages: true },
    });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_CREDIT_SHELL_ISSUED",
      entityType: "TRAVEL_CREDIT_SHELL", entityId: created.id, newValue: { expenseId, currencyCode: created.currencyCode }, ip, userAgent,
    });
    return created;
  });
  return NextResponse.json(serializeCreditShell(shell), { status: 201 });
}
