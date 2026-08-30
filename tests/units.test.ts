import { describe, expect, it } from 'vitest';
import { formatCents, percentOf, roundCents } from '../src/lib/money';
import { ttlToMs } from '../src/lib/jwt';
import { ApiError } from '../src/lib/errors';

describe('money helpers', () => {
  it('rounds percentages to whole cents', () => {
    expect(percentOf(1000, 8.25)).toBe(83);
    expect(percentOf(2999, 8.875)).toBe(266);
    expect(percentOf(0, 10)).toBe(0);
  });

  it('never produces fractional cents', () => {
    expect(Number.isInteger(percentOf(3333, 7.375))).toBe(true);
    expect(roundCents(10.4)).toBe(10);
    expect(roundCents(10.5)).toBe(11);
  });

  it('formats for display', () => {
    expect(formatCents(3031)).toBe('$30.31');
    expect(formatCents(0)).toBe('$0.00');
  });
});

describe('ttlToMs', () => {
  it('parses the supported units', () => {
    expect(ttlToMs('30s')).toBe(30_000);
    expect(ttlToMs('15m')).toBe(900_000);
    expect(ttlToMs('12h')).toBe(43_200_000);
    expect(ttlToMs('30d')).toBe(2_592_000_000);
  });

  it('returns 0 for anything it cannot parse', () => {
    expect(ttlToMs('soon')).toBe(0);
    expect(ttlToMs('')).toBe(0);
  });
});

describe('ApiError', () => {
  it('carries status and code', () => {
    const error = ApiError.forbidden('nope');
    expect(error.status).toBe(403);
    expect(error.code).toBe('forbidden');
    expect(error.message).toBe('nope');
  });
});
