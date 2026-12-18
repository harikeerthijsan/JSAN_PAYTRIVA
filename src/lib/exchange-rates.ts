import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { FRANKFURTER_SOURCE, fetchFrankfurterRate } from "@/lib/frankfurter";

type RateClient = Prisma.TransactionClient | typeof db;

const DAY_MS = 86_400_000;
const RECHECK_MS = 6 * 3_600_000;
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
// currency|day -> time of the last check, so forms and submissions don't call Frankfurter repeatedly.
const lastChecked = new Map<string, number>();

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Make sure a Frankfurter rate for `currencyCode` on `onDate` (UTC day) is saved, so the normal
 * "latest rate on or before the date" lookup picks it up. A rate already saved for that day — from
 * Frankfurter or entered by an administrator — is kept and nothing is fetched. Future dates use the
 * latest published rate. Network failures are swallowed: existing saved rates still apply.
 * Call this before opening a database transaction, never inside one.
 */
export async function ensureFrankfurterRate(currencyCode: string, onDate: Date = new Date()): Promise<void> {
  const code = currencyCode.trim().toUpperCase();
  if (code === "USD" || !/^[A-Z]{3}$/.test(code) || !Number.isFinite(onDate.getTime())) return;
  const today = utcDay(new Date());
  const day = utcDay(onDate) > today ? today : utcDay(onDate);
  const key = `${code}|${day}`;
  const checked = lastChecked.get(key);
  if (checked !== undefined && Date.now() - checked < RECHECK_MS) return;
  if (lastChecked.size > 2000) lastChecked.clear();
  lastChecked.set(key, Date.now());
  try {
    const start = new Date(`${day}T00:00:00.000Z`);
    const [currency, sameDay] = await Promise.all([
      db.paymentCurrency.findUnique({ where: { code }, select: { code: true } }),
      db.currencyExchangeRate.findFirst({
        where: { currencyCode: code, effectiveAt: { gte: start, lt: new Date(start.getTime() + DAY_MS) } },
        select: { id: true },
      }),
    ]);
    if (!currency || sameDay) return;
    const rate = await fetchFrankfurterRate(code, { date: day });
    if (!rate) {
      lastChecked.set(key, Date.now() - RECHECK_MS + RETRY_AFTER_FAILURE_MS);
      return;
    }
    await db.currencyExchangeRate.createMany({
      data: [{ currencyCode: code, usdPerUnit: rate.usdPerUnit, source: FRANKFURTER_SOURCE, effectiveAt: new Date(`${rate.date}T00:00:00.000Z`) }],
      skipDuplicates: true,
    });
  } catch (error) {
    lastChecked.set(key, Date.now() - RECHECK_MS + RETRY_AFTER_FAILURE_MS);
    console.warn(`Could not refresh the ${code} exchange rate from Frankfurter.`, error);
  }
}

/** Refresh today's Frankfurter rate for every active non-USD currency. */
export async function ensureLatestFrankfurterRates(): Promise<void> {
  try {
    const currencies = await db.paymentCurrency.findMany({ where: { isActive: true, code: { not: "USD" } }, select: { code: true } });
    await Promise.all(currencies.map((currency) => ensureFrankfurterRate(currency.code)));
  } catch (error) {
    console.warn("Could not refresh exchange rates from Frankfurter.", error);
  }
}

/**
 * The USD-per-unit rate that applies to `currencyCode` on `onDate`: the latest saved rate effective
 * on or before that date. When two rates share an effective date, the most recently saved one wins.
 */
export async function findUsdRate(client: RateClient, currencyCode: string, onDate: Date) {
  if (currencyCode === "USD") return { usdPerUnit: new Prisma.Decimal(1), source: "USD base currency", effectiveAt: onDate };
  return client.currencyExchangeRate.findFirst({
    where: { currencyCode, effectiveAt: { lte: onDate } },
    orderBy: [{ effectiveAt: "desc" }, { fetchedAt: "desc" }],
    select: { usdPerUnit: true, source: true, effectiveAt: true },
  });
}
