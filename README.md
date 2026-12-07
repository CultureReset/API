# API (Toast API)

**What it is.** The backend for "Toast", a restaurant management platform in the style of Toast POS (Express, TypeScript, Prisma, PostgreSQL). It is a generic restaurant SaaS and is not part of the A NEXT GENT / NODE product line.

**What it does.** One multi-tenant REST API for sign-in, menus, orders and pricing, payments and refunds, staff and labor, inventory and purchase orders, guest CRM and gift cards, marketing campaigns, reporting, device records, a public guest-ordering storefront and a public demo-request endpoint.

**Status.** Working prototype, backend only. It was written on 2026-08-30 (2 commits) and has not changed since. Card payments are only recorded as ledger entries, and password-reset emails are not sent. The same server code was later copied into the `Toast` repo, which is the more complete, consolidated version (see below).

## Where it fits

Standalone. It does not connect to Ghost, Paperclip or any A NEXT GENT service. Relationship to other repos: the `Toast` repo holds this same server (as `apps/server`) plus the web app and a shared database package. The Toast web app's own README still points at this repo as "the Toast API". Treat this repo as the earlier, standalone copy of the backend.

## How it works

1. `src/server.ts` starts the Express app built by `createApp()` in `src/app.ts` (helmet, cors, compression, cookie-parser, morgan, rate limiters, `/health`, then `/api/v1`) and shuts down gracefully.
2. `src/routes/index.ts` mounts 16 module routers under `/api/v1`: `auth`, `restaurants`, `team`, `menus`, `orders`, `payments`, `customers`, `floor`, `labor`, `inventory`, `reports`, `settings`, `marketing`, `devices`, `storefront` (public), `leads` (public).
3. Protected routers use `requireAuth` (`middleware/auth.ts`, JWT bearer), then `resolveRestaurant` (`middleware/tenant.ts`), which picks the location from the route param, the `X-Restaurant-Id` header or the caller's only membership, and checks membership before any query. `requireRole` (`middleware/rbac.ts`) enforces the ranking OWNER > ADMIN > MANAGER > SERVER/BARTENDER/CASHIER > KITCHEN > READ_ONLY. `validate.ts` runs zod schemas on body and query.
4. Auth (`modules/auth/auth.service.ts`): 15-minute access tokens, 30-day rotating refresh tokens stored hashed, POS PIN login, password reset tokens (stored, not emailed), constant-time login.
5. Orders (`modules/orders/order.service.ts`): `recalculateOrder` prices line totals, then check discounts, service charges, tax on the post-discount base; tip is added at payment time. Money is integer cents (`lib/money.ts`).
6. Payments (`modules/payments/payment.controller.ts`): records tenders against a check (CARD, CASH, GIFT_CARD, HOUSE_ACCOUNT, EXTERNAL, OTHER), supports split tenders, tip adjustment and refunds. The code comment says to swap `simulateAuthorization` for a real gateway.
7. Rate limits (`middleware/rateLimit.ts`): a general per-IP limiter, a credential limiter keyed on IP plus targeted account, and a per-IP backstop.
8. New restaurants get starter menus, taxes and settings from `modules/restaurants/restaurant.defaults.ts`.

## What's inside

| Path | Contents |
|---|---|
| `src/app.ts`, `src/server.ts` | App wiring and listener |
| `src/config/env.ts` | Typed env loading. In production it refuses to boot without the JWT secrets; in dev it falls back to a built-in dev-only secret |
| `src/lib/` | asyncHandler, errors, http helpers (pagination, `{data}` envelope), jwt, money, password (bcryptjs), prisma client |
| `src/middleware/` | auth, tenant, rbac, validate, error, rateLimit |
| `src/modules/<domain>/` | One controller per domain; `auth` also has a service and schema, `orders` has `order.service.ts` |
| `prisma/schema.prisma` | 32 models (Organization, User, Membership, Restaurant, Menu, MenuItem, Modifier*, Order, OrderItem, Payment, Refund, TimeEntry, InventoryItem, PurchaseOrder, Campaign, GiftCard, Device, AuditLog, Lead and others) and 17 enums |
| `prisma/migrations/20260830005541_init/` | Single initial migration |
| `prisma/seed.ts` | Demo business "Harbor and Vine": 2 locations, staff, menus, 90 days of orders |
| `tests/` | `units.test.ts` (unit) and `api.test.ts` (supertest end to end; skipped when no database is reachable) |
| `docker-compose.yml` | PostgreSQL 16 on :5432 |
| `.env.example` | Variable names with placeholders |

## Run / deploy

```
cp .env.example .env
npm install
docker compose up -d        # Postgres 16 on :5432
npm run prisma:migrate
npm run seed
npm run dev                 # http://localhost:4000, API at /api/v1, health at /health
```

Other scripts: `build`, `start` (runs `dist/server.js`), `typecheck`, `lint`, `prisma:deploy` (for production), `db:reset`, `prisma:studio`, `test` (vitest).

Env var names: `NODE_ENV`, `PORT`, `API_URL`, `WEB_URL`, `CORS_ORIGINS`, `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `BCRYPT_ROUNDS`, `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `AUTH_IP_RATE_LIMIT_MAX`. No Dockerfile, CI or hosting config is included; Docker is only for the database.

## Last month

Nothing. There are no commits since 2026-11-07. Full history (both 2026-08-30): "Build Toast platform API" and "Fix guest checkout total and per-account auth rate limiting". The repo has a second branch, `claude/repo-code-analysis-y4n1k7`.

## Gaps and risks

- I did not run the tests or install dependencies. The integration tests need Postgres.
- Cards are not authorized; payment rows are bookkeeping only. Gift cards, loyalty and device records are plain database rows with no hardware or processor behind them.
- Password-reset tokens are stored but not emailed.
- Duplicated by `Toast/apps/server`: the server code is identical apart from imports (`@toast/database` instead of local Prisma). The two will drift if both are edited.
- `docker-compose.yml` and the README contain demo credentials (database user and the seeded demo accounts/PINs) intended for local use only; `src/config/env.ts` has a dev-only fallback JWT secret that must not be used in production. No real secrets were noticed.
