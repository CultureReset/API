import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

/**
 * Collapses an IPv6 address to its /64 prefix so a single client cannot rotate
 * through the addresses its provider hands it to get a fresh budget each time.
 */
function normalizeIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  return ip.split(':').slice(0, 4).join(':');
}

const shared = {
  standardHeaders: true as const,
  legacyHeaders: false as const,
  skip: () => env.isTest,
  message: { error: { code: 'rate_limited', message: 'Too many requests. Please slow down.' } },
};

export const apiLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.max,
  ...shared,
});

/**
 * Credential endpoints.
 *
 * Keyed on IP **and** the account being targeted, not IP alone: every device in
 * a restaurant shares one public address, so an IP-only budget would lock the
 * whole staff out at shift change while barely slowing an attacker working
 * through a list of accounts. Per-account keying throttles brute force against
 * any single login without penalising a busy location.
 */
/** Exported so the keying rule can be tested directly. */
export function credentialKey(req: Pick<Request, 'ip' | 'body'>): string {
  const body = req.body as { email?: string; restaurantId?: string } | undefined;
  const account = body?.email?.trim().toLowerCase() || body?.restaurantId || 'anonymous';
  return `${normalizeIp(req.ip)}:${account}`;
}

export const authLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.authMax,
  keyGenerator: credentialKey,
  ...shared,
});

/**
 * Backstop for the whole auth surface, so one IP cannot cycle through many
 * accounts to stay under the per-account limit.
 */
export const authIpLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.authIpMax,
  ...shared,
});
