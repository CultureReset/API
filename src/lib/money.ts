/** Rounds to the nearest cent, avoiding float drift on percentage math. */
export function roundCents(value: number): number {
  return Math.round(value + Number.EPSILON);
}

export function percentOf(amountCents: number, percent: number): number {
  return roundCents((amountCents * percent) / 100);
}

export function formatCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}
