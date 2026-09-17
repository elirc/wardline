/**
 * An amount in hundredths of the clinic group's currency. Always a whole number. Only currencies
 * with two decimals are supported, so not yen or dinars.
 */
export type Cents = number;

export function assertCents(value: number): Cents {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not a whole number of cents: ${value}`);
  return value;
}

export function sumCents(amounts: Iterable<Cents>): Cents {
  let total = 0;
  for (const amount of amounts) total += assertCents(amount);
  return assertCents(total);
}

export function multiplyCents(unit: Cents, quantity: number): Cents {
  if (!Number.isSafeInteger(quantity)) throw new RangeError(`Not a whole quantity: ${quantity}`);
  return assertCents(assertCents(unit) * quantity);
}

/** Splits an amount by weight. The parts always add up to the original amount. */
export function allocateCents(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  if (weightSum <= 0 || weights.some((weight) => weight < 0)) {
    throw new RangeError('Weights must be zero or more, and at least one must be above zero');
  }
  const exact = weights.map((weight) => (Math.abs(total) * weight) / weightSum);
  const parts = exact.map(Math.floor);
  let left = Math.abs(total) - parts.reduce((sum, part) => sum + part, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    left -= 1;
  }
  return total < 0 ? parts.map((part) => (part === 0 ? 0 : -part)) : parts;
}

export function formatCents(amount: Cents, currency = 'USD', locale = 'en-US'): string {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  if (format.resolvedOptions().maximumFractionDigits !== 2) {
    throw new RangeError(`Only currencies with two decimals are supported, not ${currency}`);
  }
  return format.format(assertCents(amount) / 100);
}

/** Reads what someone typed into an amount field, such as "1,250.5". Returns null if unclear. */
export function parseCents(text: string): Cents | null {
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match?.[1]) return null;
  const cents =
    Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}
