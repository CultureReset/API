# API (Toast API)

Backend for a multi-restaurant management platform modelled on a point-of-sale product: menus, orders, payments records, staff, inventory, guests, marketing and reports.

## What it is

Despite the repo name "API", this is generic restaurant software, not the Gulf Coast Radar database gateway (gcr-api-clean). It is an API only; no front end is included.

## How it works

- Express + TypeScript + Prisma + PostgreSQL (`package.json` name `@culturereset/toast-api`).
- `src/server.ts` is the listener, `src/app.ts` exports `createApp()`, and `src/routes/index.ts` mounts every module under `/api/v1`: `auth`, `restaurants`, `team`, `menus`, `orders`, `payments`, `customers`, `floor`, `labor`, `inventory`, `reports`, plus marketing, devices, settings, storefront and leads modules in `src/modules/`.
- Data model in `prisma/schema.prisma` (38 models, created by one migration in `prisma/migrations/`).
- Multi-tenant: `src/middleware/tenant.ts` resolves the restaurant from the URL, an `X-Restaurant-Id` header or the caller's only membership and checks membership. Other middleware: JWT auth, role-based access, rate limits, zod validation.
- Payments only record payment details (method, brand, last four digits); no payment-processor calls exist in `src/`.
- Public storefront (`GET /storefront/:slug`) and lead capture live in `modules/storefront` and `modules/leads`.
- `prisma/seed.ts` builds a demo organisation with two locations and 90 days of orders. `docker-compose.yml` starts Postgres 16. Tests in `tests/` use vitest and supertest.

## Run it

```sh
cp .env.example .env     # set DATABASE_URL and the JWT secrets
npm install
docker compose up -d     # Postgres 16
npm run prisma:migrate
npm run seed
npm run dev              # http://localhost:4000
npm test
```

Health check: `GET /health`; API root: `GET /api/v1`.

Environment variable names: `NODE_ENV`, `PORT`, `API_URL`, `WEB_URL`, `CORS_ORIGINS`, `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `BCRYPT_ROUNDS`, plus rate-limit settings. In production the server refuses to start without the JWT secrets.

## Status

Stalled: a substantial, tested single-commit backend with no front end, no real payment processing and no deployment config.

## Where it fits

```mermaid
flowchart LR
  Web[Restaurant site / POS front end<br/>not in this repo] -->|/api/v1| API[Express API]
  API --> Prisma[Prisma]
  Prisma --> PG[(PostgreSQL)]
```

It calls no other CultureReset service and nothing in the account calls it.

## Related repos

None duplicated or fed. It is unrelated to gcr-api-clean, which uses Supabase rather than Prisma/Postgres.
