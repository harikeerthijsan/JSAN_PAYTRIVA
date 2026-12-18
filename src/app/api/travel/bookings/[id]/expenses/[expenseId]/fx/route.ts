import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { ensureFrankfurterRate } from "@/lib/exchange-rates";
import { TRAVEL_FINANCE, fxSchema, convertTravelAmount, serializeExpenseFinance, dateOrNull } from "@/lib/travel-finance";

type RouteContext = { params: Promise<{ id: string; expenseId: string }> };

// Compute and snapshot the EUR/USD conversion for a traveler expense from PAYTRIVA's configured
// historical rates. Unsupported currencies or missing rates return an explicit unavailable state.
// The stored snapshot is only changed by this audited action, so later master-rate edits never
// alter it.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_FINANCE);
  if ("response" in access) return access.response;
  let body: unknown = {};
  try { body = (await request.json()) ?? {}; } catch { body = {}; }
  const parsed = fxSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid FX request.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const { id, expenseId } = await context.params;

  const expense = await db.travelExpense.findUnique({ where: { id: expenseId }, include: { booking: { select: { id: true, createdById: true, bookingDate: true } } } });
  if (!expense || expense.bookingId !== id || expense.booking.createdById !== access.user.id) return jsonError("Traveler expense not found.", 404);
  if (!expense.amountLocal || !expense.currencyCode) return jsonError("Set the original amount and currency before converting.", 400);

  const effectiveDate = dateOrNull(parsed.data.effectiveDate || undefined) ?? expense.booking.bookingDate ?? new Date();
  const { ip, userAgent } = auditContext(request);
  await Promise.all([ensureFrankfurterRate(expense.currencyCode, effectiveDate), ensureFrankfurterRate("EUR", effectiveDate)]);
  try {
    const result = await db.$transaction(async (tx) => {
      const fx = await convertTravelAmount(tx, expense.currencyCode!, new Prisma.Decimal(expense.amountLocal!), effectiveDate);
      if (!fx.ok) return { ok: false as const, code: fx.code, message: fx.message };
      const updated = await tx.travelExpense.update({
        where: { id: expenseId },
        data: {
          amountUsd: fx.amountUsd,
          amountEur: fx.amountEur,
          fxRate: fx.fxRate,
          fxDirection: "USD_PER_UNIT",
          fxRateSource: fx.source,
          fxEffectiveDate: fx.effectiveDate,
          fxProvenance: fx.provenance,
        },
      });
      await recordAudit(tx, {
        actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_EXPENSE_FX_SNAPSHOT",
        entityType: "TRAVEL_EXPENSE", entityId: expenseId,
        newValue: { currencyCode: expense.currencyCode, fxRate: fx.fxRate.toString(), source: fx.source, effectiveDate: fx.effectiveDate.toISOString().slice(0, 10) },
        ip, userAgent,
      });
      return { ok: true as const, updated };
    });
    if (!result.ok) return NextResponse.json({ error: "Conversion unavailable.", blocker: { code: result.code, message: result.message } }, { status: 422 });
    return NextResponse.json(serializeExpenseFinance(result.updated));
  } catch (error) {
    console.error("Travel FX conversion failed.", error);
    return jsonError("The conversion could not be saved. Please try again.", 500);
  }
}
