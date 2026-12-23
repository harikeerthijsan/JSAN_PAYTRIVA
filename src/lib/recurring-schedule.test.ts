import assert from "node:assert/strict";
import { test } from "node:test";
import { firstRunDate, nextRunDate, occurrenceInMonth } from "@/lib/recurring-schedule";

const iso = (date: Date) => date.toISOString().slice(0, 10);

test("a day past the end of the month is clamped to the last day", () => {
  assert.equal(iso(occurrenceInMonth(2027, 1, 31)), "2027-02-28");
  assert.equal(iso(occurrenceInMonth(2028, 1, 31)), "2028-02-29");
  assert.equal(iso(occurrenceInMonth(2027, 3, 31)), "2027-04-30");
  assert.equal(iso(occurrenceInMonth(2026, 12, 5)), "2027-01-05");
});

test("the first run is the next occurrence after today", () => {
  assert.equal(iso(firstRunDate(new Date("2026-12-23T10:00:00Z"), 28)), "2026-12-28");
  assert.equal(iso(firstRunDate(new Date("2026-12-23T10:00:00Z"), 23)), "2027-01-23");
  assert.equal(iso(firstRunDate(new Date("2026-12-23T10:00:00Z"), 5)), "2027-01-05");
});

test("later runs step whole months from the previous run without drifting", () => {
  let run = new Date("2027-01-31T00:00:00Z");
  const monthly: string[] = [];
  for (let index = 0; index < 4; index += 1) { run = nextRunDate(run, "MONTHLY", 31); monthly.push(iso(run)); }
  assert.deepEqual(monthly, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
  assert.equal(iso(nextRunDate(new Date("2027-11-15T00:00:00Z"), "QUARTERLY", 15)), "2028-02-15");
  assert.equal(iso(nextRunDate(new Date("2028-02-29T00:00:00Z"), "YEARLY", 29)), "2029-02-28");
});
