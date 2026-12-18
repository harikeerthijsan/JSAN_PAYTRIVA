import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchFrankfurterRate } from "./frankfurter";

function fakeFetch(body: unknown, ok = true, seen: string[] = []): typeof fetch {
  return (async (url: string) => {
    seen.push(url);
    return { ok, json: async () => body } as Response;
  }) as unknown as typeof fetch;
}

test("fetches the latest and historical EUR to USD rate", async () => {
  const seen: string[] = [];
  const latest = await fetchFrankfurterRate("eur", { fetcher: fakeFetch({ base: "EUR", quote: "USD", rate: 1.1568, date: "2026-12-17" }, true, seen) });
  assert.deepEqual(latest, { usdPerUnit: "1.1568", date: "2026-12-17" });
  const dated = await fetchFrankfurterRate("GBP", { date: "2026-12-13", fetcher: fakeFetch({ base: "GBP", quote: "USD", rate: 1.27, date: "2026-12-12" }, true, seen) });
  assert.deepEqual(dated, { usdPerUnit: "1.27", date: "2026-12-12" });
  assert.equal(seen[0], "https://api.frankfurter.dev/v2/rate/eur/usd");
  assert.equal(seen[1], "https://api.frankfurter.dev/v2/rate/gbp/usd?date=2026-12-13");
});

test("rejects USD, bad input, errors and malformed or later-dated rows", async () => {
  const good = { base: "EUR", quote: "USD", rate: 1.1, date: "2026-12-10" };
  assert.equal(await fetchFrankfurterRate("USD", { fetcher: fakeFetch(good) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { date: "12/10/2026", fetcher: fakeFetch(good) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { fetcher: fakeFetch(good, false) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { fetcher: fakeFetch({ ...good, base: "GBP" }) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { fetcher: fakeFetch({ ...good, rate: 0 }) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { fetcher: fakeFetch({ ...good, date: "2026-02-30" }) }), null);
  assert.equal(await fetchFrankfurterRate("EUR", { date: "2026-12-09", fetcher: fakeFetch(good) }), null);
  const throwing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  assert.equal(await fetchFrankfurterRate("EUR", { fetcher: throwing }), null);
});
