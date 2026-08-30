import dotenv from 'dotenv';
dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const isTest = process.env.NODE_ENV === 'test';
const devSecret = 'development-only-secret-do-not-use-in-production-000';

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isTest,
  port: int('PORT', 4000),
  apiUrl: process.env.API_URL ?? 'http://localhost:4000',
  webUrl: process.env.WEB_URL ?? 'http://localhost:3000',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  databaseUrl: process.env.DATABASE_URL ?? '',
  jwt: {
    accessSecret: process.env.NODE_ENV === 'production'
      ? required('JWT_ACCESS_SECRET')
      : process.env.JWT_ACCESS_SECRET ?? devSecret,
    refreshSecret: process.env.NODE_ENV === 'production'
      ? required('JWT_REFRESH_SECRET')
      : process.env.JWT_REFRESH_SECRET ?? `${devSecret}-refresh`,
    accessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    refreshTtl: process.env.JWT_REFRESH_TTL ?? '30d',
  },
  bcryptRounds: int('BCRYPT_ROUNDS', 10),
  rateLimit: {
    windowMs: int('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
    // Per IP. A busy location NATs several terminals plus the dashboard's
    // polling behind one address, so this has to clear that comfortably.
    max: int('RATE_LIMIT_MAX', 3000),
    // Per IP+account. Generous enough that a shared restaurant IP is never
    // the thing that blocks a shift change.
    authMax: int('AUTH_RATE_LIMIT_MAX', 30),
    // Backstop across every account from one IP.
    authIpMax: int('AUTH_IP_RATE_LIMIT_MAX', 300),
  },
};
