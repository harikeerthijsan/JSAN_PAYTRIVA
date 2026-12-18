import { NextResponse } from "next/server";
import { jsonError, requireUser } from "@/lib/api";
import { db } from "@/lib/db";
import { ensureFrankfurterRate, findUsdRate } from "@/lib/exchange-rates";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/supported-currencies";

/**
 * The USD-per-unit rate that a form should show for a currency on a date (default: today).
 * Fetches the Frankfurter rate for that date first if none is saved yet, so the preview matches
 * what the server will use on submission.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const params = new URL(request.url).searchParams;
  const currencyCode = (params.get("currency") ?? "").trim().toUpperCase();
  if (!(SUPPORTED_CURRENCY_CODES as readonly string[]).includes(currencyCode)) return jsonError("Select a supported currency.", 400);
  const dateValue = params.get("date") || new Date().toISOString().slice(0, 10);
  const date = new Date(`${dateValue}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dateValue) {
    return jsonError("Enter a valid date.", 400);
  }
  await ensureFrankfurterRate(currencyCode, date);
  const rate = await findUsdRate(db, currencyCode, date);
  return NextResponse.json({
    currencyCode,
    date: dateValue,
    rate: rate
      ? { usdPerUnit: rate.usdPerUnit.toString(), source: rate.source, effectiveAt: rate.effectiveAt.toISOString() }
      : null,
  });
}
