# Toast API

Backend for the Toast restaurant management platform: authentication, menus,
ordering, payments, staff and labor, inventory, guests, marketing, and reporting.

Built with **Express + TypeScript + Prisma + PostgreSQL**.

---

## Quick start

```bash
cp .env.example .env          # then set DATABASE_URL and the JWT secrets
npm install
docker compose up -d          # starts PostgreSQL 16 on :5432
npm run prisma:migrate        # creates the schema
npm run seed                  # demo org, 2 locations, 90 days of orders
npm run dev                   # http://localhost:4000
```

Health check: `GET /health`. API root: `GET /api/v1`.

### Demo accounts

| Email | Password | Role |
|---|---|---|
| `owner@harborandvine.com` | `Toast1234` | Owner |
| `maya@harborandvine.com` | `Toast1234` | Admin |
| `andre@harborandvine.com` | `Toast1234` | Manager |
| `priya@harborandvine.com` | `Toast1234` | Server |
| `nour@harborandvine.com` | `Toast1234` | Kitchen |

POS quick-login PINs: `1111` (owner), `1234` (Maya), `3456` (Priya).

---

## Architecture

```
src/
  config/env.ts          Typed environment loading; fails fast in production
  lib/                   Prisma client, JWT, password hashing, money math, errors
  middleware/            auth · tenant resolution · RBAC · zod validation · errors · rate limits
  modules/<domain>/      One router (+ service where the logic is non-trivial) per domain
  routes/index.ts        Mounts every module under /api/v1
  app.ts                 Express wiring; createApp() is also what the tests drive
  server.ts              Listener + graceful shutdown
prisma/
  schema.prisma          32 models covering the full platform
  seed.ts                Demo data generator
```

### Multi-tenancy

Every request that touches location data passes through `resolveRestaurant`,
which picks the location from the `:restaurantId` param, the `X-Restaurant-Id`
header, or the caller's sole membership — and verifies membership before any
query runs. Handlers then scope on `req.restaurantId`, so one operator can never
read another's data.

### Roles

`OWNER > ADMIN > MANAGER > {SERVER, BARTENDER, CASHIER} > KITCHEN > READ_ONLY`

`requireRole(Role.MANAGER)` admits anything at or above manager. Voids, refunds,
discounts, menu edits and staff changes are manager-and-up; taking orders and
payments is open to service staff.

### Auth

Short-lived JWT access tokens (15m) plus rotating refresh tokens (30d). Refresh
tokens are stored **hashed**, so a database leak cannot be replayed, and the
presented token is revoked the moment a new one is issued. Login timing is
constant whether or not the email exists, and password reset always returns the
same response so neither endpoint can enumerate accounts.

### Money

All amounts are integer cents. `lib/money.ts` is the only place rounding
happens. Pricing order: line totals → check discounts → service charges → tax on
the post-discount taxable base → tip at payment time.

`order.totalCents` **excludes** the tip, which lives on the payment alongside
the amount. Anything guest-facing therefore has to add the two back together —
the storefront order response returns `amountChargedCents` for exactly that, so
a guest is never quoted one number and charged another.

### Rate limiting

The credential limiter is keyed on IP **and** the account being targeted. Every
terminal in a restaurant shares one public address, so an IP-only budget would
lock the whole staff out at shift change while barely slowing an attacker
working through a list of accounts. A looser per-IP backstop
(`AUTH_IP_RATE_LIMIT_MAX`) still stops one address cycling through many
accounts.

---

## Endpoints

| Area | Base | Notes |
|---|---|---|
| Auth | `/api/v1/auth` | register, login, PIN login, refresh, logout, reset, sessions |
| Locations | `/api/v1/restaurants` | list, create, update, hours |
| Team | `/api/v1/team` | staff CRUD, roles, hourly rates, POS PINs |
| Menus | `/api/v1/menus` | menus, groups, items, modifier groups, 86-ing, reorder |
| Orders | `/api/v1/orders` | quote, open, add items, send to kitchen, discount, void, cancel |
| Payments | `/api/v1/payments` | split tenders, tip adjust, refunds |
| Guests | `/api/v1/customers` | CRM, loyalty points, guest stats |
| Floor | `/api/v1/floor` | sections, tables, table states, reservations |
| Labor | `/api/v1/labor` | clock in/out, timesheet edits, live shift totals |
| Inventory | `/api/v1/inventory` | stock, counts, vendors, purchase orders, receiving |
| Reports | `/api/v1/reports` | overview, by day, by hour, product mix, payments, channels, labor, servers |
| Settings | `/api/v1/settings` | tax rates, dining options, discounts, service charges |
| Marketing | `/api/v1/marketing` | campaigns, audiences, gift cards |
| Devices | `/api/v1/devices` | terminals, KDS, printers, heartbeats |
| Storefront | `/api/v1/storefront/:slug` | **public** — menu, quote, place order, track order |
| Leads | `/api/v1/leads` | **public** — demo requests from the marketing site |

Responses are `{ data }`, or `{ data, meta }` when paginated. Errors are
`{ error: { code, message, details? } }`.

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Watch mode |
| `npm run build` / `start` | Compile to `dist/` and run |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest — unit + end-to-end over the real app |
| `npm run prisma:migrate` | Create/apply a migration |
| `npm run db:reset` | Drop, re-migrate, re-seed |
| `npm run prisma:studio` | Browse the data |

Tests run against a live database and skip the integration cases automatically
when none is reachable, so the unit suite still runs anywhere.

---

## Production notes

Before going live:

1. Set `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to real 32+ character
   secrets — the app refuses to boot without them when `NODE_ENV=production`.
2. Set `CORS_ORIGINS` to your web origin(s).
3. Run `npm run prisma:deploy` rather than `migrate dev`.
4. Card payments are recorded as ledger entries, not authorizations. Wire a real
   gateway into `modules/payments/payment.controller.ts` before taking cards.
5. Password-reset tokens are generated and stored but not emailed — connect a
   mail transport in `modules/auth/auth.service.ts`.
