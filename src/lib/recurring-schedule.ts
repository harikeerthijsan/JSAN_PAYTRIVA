// Date arithmetic for recurring payments. Pure functions (UTC dates) so they can be unit tested.

export const RECURRING_FREQUENCIES = ["MONTHLY", "QUARTERLY", "YEARLY"] as const;
export type RecurringFrequencyKey = typeof RECURRING_FREQUENCIES[number];

const MONTH_STEP: Record<RecurringFrequencyKey, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** The given day in a month, clamped to the month's last day (31 → 28/29 in February, 30 in April). */
export function occurrenceInMonth(year: number, monthIndex: number, dayOfMonth: number): Date {
  const normalizedYear = year + Math.floor(monthIndex / 12);
  const normalizedMonth = ((monthIndex % 12) + 12) % 12;
  return new Date(Date.UTC(normalizedYear, normalizedMonth, Math.min(dayOfMonth, daysInMonth(normalizedYear, normalizedMonth))));
}

/** First run: the next time the chosen day comes round, strictly after `from` (today counts as passed). */
export function firstRunDate(from: Date, dayOfMonth: number): Date {
  const thisMonth = occurrenceInMonth(from.getUTCFullYear(), from.getUTCMonth(), dayOfMonth);
  const startOfToday = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  return thisMonth.getTime() > startOfToday ? thisMonth : occurrenceInMonth(from.getUTCFullYear(), from.getUTCMonth() + 1, dayOfMonth);
}

/** The run after `previous`, stepping whole months from the previous run so dates never drift. */
export function nextRunDate(previous: Date, frequency: RecurringFrequencyKey, dayOfMonth: number): Date {
  return occurrenceInMonth(previous.getUTCFullYear(), previous.getUTCMonth() + MONTH_STEP[frequency], dayOfMonth);
}

export function frequencyLabel(frequency: RecurringFrequencyKey): string {
  return frequency === "MONTHLY" ? "monthly" : frequency === "QUARTERLY" ? "every 3 months" : "yearly";
}
