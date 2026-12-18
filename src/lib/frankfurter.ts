export const FRANKFURTER_SOURCE = "Frankfurter";

export type FrankfurterRate = { usdPerUnit: string; date: string };

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Fetch USD per one unit of `code` from Frankfurter (api.frankfurter.dev/v2). With `date`, returns
 * the rate published on that date or, for weekends/holidays, the latest earlier observation; the
 * returned `date` is always the actual observation date. Returns null on any network or shape error.
 */
export async function fetchFrankfurterRate(
  code: string,
  options: { date?: string; fetcher?: typeof fetch } = {},
): Promise<FrankfurterRate | null> {
  const base = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(base) || base === "USD") return null;
  if (options.date !== undefined && !isoDate.test(options.date)) return null;
  const fetcher = options.fetcher ?? fetch;
  const url = `https://api.frankfurter.dev/v2/rate/${base.toLowerCase()}/usd${options.date ? `?date=${options.date}` : ""}`;
  try {
    const response = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const row: unknown = await response.json();
    if (!row || typeof row !== "object") return null;
    const { base: rowBase, quote, rate, date } = row as Record<string, unknown>;
    if (rowBase !== base || quote !== "USD" || typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
    if (typeof date !== "string" || !isoDate.test(date)) return null;
    const published = new Date(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(published.getTime()) || published.toISOString().slice(0, 10) !== date) return null;
    // Never accept an observation later than the date asked for.
    if (options.date && date > options.date) return null;
    const usdPerUnit = rate.toString();
    if (!/^\d+(?:\.\d+)?$/.test(usdPerUnit)) return null;
    return { usdPerUnit, date };
  } catch {
    return null;
  }
}
