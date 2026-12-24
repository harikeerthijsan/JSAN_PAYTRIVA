// Pure rules for splitting a booking's automatic payment between its traveler rows (unit tested).

export type AllocationExpense = { id: string; currencyCode: string | null; amountLocal: string | null };

const SCALE = BigInt(1_000_000); // amounts are stored with 6 decimals
const ZERO = BigInt(0);

function toUnits(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  return BigInt(match[1]) * SCALE + BigInt((match[2] ?? "").padEnd(6, "0"));
}

function fromUnits(units: bigint): string {
  const whole = units / SCALE;
  const fraction = (units % SCALE).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/**
 * Each traveler row in the payment's currency receives its own amount, in order, until the payment
 * is used up, so allocations never exceed what was paid. Rows in another currency, or without an
 * amount, are left for a person to allocate (cross-currency allocation is not allowed).
 */
export function planAutoAllocations(total: string, currencyCode: string, expenses: AllocationExpense[]): Array<{ expenseId: string; amount: string }> {
  let remaining = toUnits(total);
  if (remaining === null || remaining <= ZERO) return [];
  const currency = currencyCode.trim().toUpperCase();
  const plan: Array<{ expenseId: string; amount: string }> = [];
  for (const expense of expenses) {
    if (remaining <= ZERO) break;
    if ((expense.currencyCode ?? "").trim().toUpperCase() !== currency || !expense.amountLocal) continue;
    const units = toUnits(expense.amountLocal);
    if (units === null || units <= ZERO) continue;
    const share = units < remaining ? units : remaining;
    plan.push({ expenseId: expense.id, amount: fromUnits(share) });
    remaining -= share;
  }
  return plan;
}
