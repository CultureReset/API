import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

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

/** Tighter budget for credential endpoints. */
export const authLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.authMax,
  ...shared,
});
