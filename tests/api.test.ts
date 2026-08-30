/**
 * End-to-end coverage over the real Express app and a real database.
 * Requires a reachable DATABASE_URL with the schema applied and seeded
 * (`npm run db:reset`). Skipped automatically when no database is available.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';

const app = createApp();
let databaseUp = false;
let token = '';
let restaurantId = '';

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    databaseUp = true;
  } catch {
    return;
  }

  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'owner@harborandvine.com', password: 'Toast1234' });

  if (login.status === 200) {
    token = login.body.data.tokens.accessToken;
    restaurantId = login.body.data.user.restaurants[0].id;
  } else {
    databaseUp = false;
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

const auth = () => ({ Authorization: `Bearer ${token}`, 'X-Restaurant-Id': restaurantId });

describe('health', () => {
  it('reports ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('auth', () => {
  it('rejects a bad password', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'owner@harborandvine.com', password: 'wrong-password' });
    expect(res.status).toBe(401);
  });

  it('validates the payload shape', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'nope' });
    expect(res.status).toBe(422);
    expect(res.body.error.details.length).toBeGreaterThan(0);
  });

  it('blocks unauthenticated access to protected routes', async () => {
    const res = await request(app).get('/api/v1/orders');
    expect(res.status).toBe(401);
  });

  it('returns the session on /me', async () => {
    if (!databaseUp) return;
    const res = await request(app).get('/api/v1/auth/me').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.email).toBe('owner@harborandvine.com');
    expect(res.body.data.restaurants.length).toBeGreaterThan(0);
  });
});

describe('orders and payments', () => {
  it('prices, opens and settles a check', async () => {
    if (!databaseUp) return;

    const items = await request(app).get('/api/v1/menus/items/all').set(auth());
    expect(items.status).toBe(200);
    const menuItemId = items.body.data[0].id;
    const unitPrice = items.body.data[0].priceCents;

    const quote = await request(app)
      .post('/api/v1/orders/quote')
      .set(auth())
      .send({ items: [{ menuItemId, quantity: 3 }] });

    expect(quote.status).toBe(200);
    expect(quote.body.data.subtotalCents).toBe(unitPrice * 3);
    expect(quote.body.data.totalCents).toBeGreaterThanOrEqual(quote.body.data.subtotalCents);

    const created = await request(app)
      .post('/api/v1/orders')
      .set(auth())
      .send({ type: 'DINE_IN', guestCount: 2, items: [{ menuItemId, quantity: 3 }] });

    expect(created.status).toBe(201);
    const order = created.body.data;
    expect(order.status).toBe('OPEN');
    expect(order.totalCents).toBe(quote.body.data.totalCents);

    const short = await request(app)
      .post('/api/v1/payments')
      .set(auth())
      .send({ orderId: order.id, method: 'CASH', amountCents: 100 });
    expect(short.status).toBe(201);

    const rest = await request(app)
      .post('/api/v1/payments')
      .set(auth())
      .send({ orderId: order.id, method: 'CARD', amountCents: order.totalCents - 100, tipCents: 400 });
    expect(rest.status).toBe(201);
    expect(rest.body.data.order.status).toBe('COMPLETED');

    const extra = await request(app)
      .post('/api/v1/payments')
      .set(auth())
      .send({ orderId: order.id, method: 'CASH', amountCents: 100 });
    expect(extra.status).toBe(409);
  });

  it('refuses an order with an unknown menu item', async () => {
    if (!databaseUp) return;
    const res = await request(app)
      .post('/api/v1/orders')
      .set(auth())
      .send({ items: [{ menuItemId: 'does-not-exist', quantity: 1 }] });
    expect(res.status).toBe(400);
  });
});

describe('reports', () => {
  it('returns overview figures', async () => {
    if (!databaseUp) return;
    const res = await request(app).get('/api/v1/reports/overview').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.grossSalesCents).toBeGreaterThan(0);
    expect(Array.isArray(res.body.data.topItems)).toBe(true);
  });

  it('buckets sales by day across the range', async () => {
    if (!databaseUp) return;
    const res = await request(app).get('/api/v1/reports/sales-by-day').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(20);
  });
});

describe('public storefront', () => {
  it('serves a published menu without a token', async () => {
    if (!databaseUp) return;
    const res = await request(app).get('/api/v1/storefront/harbor-and-vine-seaport');
    expect(res.status).toBe(200);
    expect(res.body.data.restaurant.name).toBe('Harbor & Vine');
    expect(res.body.data.menus[0].groups.length).toBeGreaterThan(0);
  });

  it('404s an unknown slug', async () => {
    if (!databaseUp) return;
    const res = await request(app).get('/api/v1/storefront/not-a-real-restaurant');
    expect(res.status).toBe(404);
  });
});
