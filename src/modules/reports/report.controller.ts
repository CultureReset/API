import { Router } from 'express';
import { type OrderStatus } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';

export const reportRouter = Router();
reportRouter.use(requireAuth, resolveRestaurant);

const rangeQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

function resolveRange(q: { from?: Date; to?: Date }) {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 29 * 86_400_000);
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  const end = new Date(to);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

const CLOSED: OrderStatus[] = ['COMPLETED', 'REFUNDED'];

/** Headline numbers for the dashboard home. */
reportRouter.get(
  '/overview',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.restaurantId!;
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });
    const spanMs = end.getTime() - start.getTime();
    const prevStart = new Date(start.getTime() - spanMs);
    const prevEnd = new Date(start.getTime() - 1);

    const closedWhere = (from: Date, to: Date) => ({
      restaurantId,
      status: { in: CLOSED },
      createdAt: { gte: from, lte: to },
    });

    const [current, previous, openOrders, guests, onShift, topItems] = await Promise.all([
      prisma.order.aggregate({
        where: closedWhere(start, end),
        _sum: { totalCents: true, taxCents: true, tipCents: true, discountCents: true, guestCount: true },
        _count: true,
        _avg: { totalCents: true },
      }),
      prisma.order.aggregate({
        where: closedWhere(prevStart, prevEnd),
        _sum: { totalCents: true },
        _count: true,
      }),
      prisma.order.count({
        where: { restaurantId, status: { in: ['OPEN', 'SENT', 'IN_PROGRESS', 'READY'] } },
      }),
      prisma.customer.count({ where: { organizationId: req.user!.organizationId } }),
      prisma.timeEntry.count({ where: { restaurantId, clockOutAt: null } }),
      prisma.orderItem.groupBy({
        by: ['name'],
        where: { order: closedWhere(start, end), voided: false },
        _sum: { quantity: true, totalCents: true },
        orderBy: { _sum: { totalCents: 'desc' } },
        take: 8,
      }),
    ]);

    const netSales = (current._sum.totalCents ?? 0) - (current._sum.taxCents ?? 0);
    const prevSales = previous._sum.totalCents ?? 0;
    const grossSales = current._sum.totalCents ?? 0;

    ok(res, {
      range: { from: start, to: end },
      grossSalesCents: grossSales,
      netSalesCents: netSales,
      taxCents: current._sum.taxCents ?? 0,
      tipsCents: current._sum.tipCents ?? 0,
      discountsCents: current._sum.discountCents ?? 0,
      orderCount: current._count,
      guestCount: current._sum.guestCount ?? 0,
      averageCheckCents: Math.round(current._avg.totalCents ?? 0),
      openOrders,
      totalGuests: guests,
      staffOnShift: onShift,
      salesChangePercent:
        prevSales > 0 ? Math.round(((grossSales - prevSales) / prevSales) * 1000) / 10 : null,
      orderChangePercent:
        previous._count > 0
          ? Math.round(((current._count - previous._count) / previous._count) * 1000) / 10
          : null,
      topItems: topItems.map((i) => ({
        name: i.name,
        quantity: i._sum.quantity ?? 0,
        salesCents: i._sum.totalCents ?? 0,
      })),
    });
  }),
);

/** Sales bucketed by day, for the dashboard trend chart. */
reportRouter.get(
  '/sales-by-day',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });

    const orders = await prisma.order.findMany({
      where: {
        restaurantId: req.restaurantId!,
        status: { in: CLOSED },
        createdAt: { gte: start, lte: end },
      },
      select: { createdAt: true, totalCents: true, taxCents: true, guestCount: true },
    });

    const buckets = new Map<string, { salesCents: number; orders: number; guests: number }>();
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      buckets.set(d.toISOString().slice(0, 10), { salesCents: 0, orders: 0, guests: 0 });
    }
    for (const order of orders) {
      const key = order.createdAt.toISOString().slice(0, 10);
      const bucket = buckets.get(key);
      if (!bucket) continue;
      bucket.salesCents += order.totalCents;
      bucket.orders += 1;
      bucket.guests += order.guestCount;
    }

    ok(res, [...buckets.entries()].map(([date, values]) => ({ date, ...values })));
  }),
);

/** Sales by hour of day, averaged across the range — the classic daypart view. */
reportRouter.get(
  '/sales-by-hour',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });
    const orders = await prisma.order.findMany({
      where: {
        restaurantId: req.restaurantId!,
        status: { in: CLOSED },
        createdAt: { gte: start, lte: end },
      },
      select: { createdAt: true, totalCents: true },
    });

    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, salesCents: 0, orders: 0 }));
    for (const order of orders) {
      const bucket = hours[order.createdAt.getHours()];
      bucket.salesCents += order.totalCents;
      bucket.orders += 1;
    }
    ok(res, hours);
  }),
);

/** Product mix: quantity, sales and margin per item. */
reportRouter.get(
  '/product-mix',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });

    const rows = await prisma.orderItem.groupBy({
      by: ['menuItemId', 'name'],
      where: {
        voided: false,
        order: {
          restaurantId: req.restaurantId!,
          status: { in: CLOSED },
          createdAt: { gte: start, lte: end },
        },
      },
      _sum: { quantity: true, totalCents: true, discountCents: true },
      orderBy: { _sum: { totalCents: 'desc' } },
      take: 200,
    });

    const menuItems = await prisma.menuItem.findMany({
      where: { id: { in: rows.map((r) => r.menuItemId).filter((id): id is string => Boolean(id)) } },
      select: { id: true, costCents: true, menuGroup: { select: { name: true } } },
    });
    const costById = new Map(menuItems.map((i) => [i.id, i]));

    const totalSales = rows.reduce((s, r) => s + (r._sum.totalCents ?? 0), 0);

    ok(
      res,
      rows.map((row) => {
        const meta = row.menuItemId ? costById.get(row.menuItemId) : undefined;
        const quantity = row._sum.quantity ?? 0;
        const salesCents = row._sum.totalCents ?? 0;
        const costCents = (meta?.costCents ?? 0) * quantity;
        return {
          menuItemId: row.menuItemId,
          name: row.name,
          group: meta?.menuGroup.name ?? 'Uncategorized',
          quantity,
          salesCents,
          costCents,
          marginCents: salesCents - costCents,
          marginPercent: salesCents > 0 ? Math.round(((salesCents - costCents) / salesCents) * 100) : 0,
          mixPercent: totalSales > 0 ? Math.round((salesCents / totalSales) * 1000) / 10 : 0,
        };
      }),
    );
  }),
);

/** Payment mix by tender type. */
reportRouter.get(
  '/payments',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });

    const rows = await prisma.payment.groupBy({
      by: ['method'],
      where: { restaurantId: req.restaurantId!, processedAt: { gte: start, lte: end } },
      _sum: { amountCents: true, tipCents: true, refundedCents: true },
      _count: true,
    });

    ok(
      res,
      rows.map((r) => ({
        method: r.method,
        count: r._count,
        amountCents: r._sum.amountCents ?? 0,
        tipCents: r._sum.tipCents ?? 0,
        refundedCents: r._sum.refundedCents ?? 0,
      })),
    );
  }),
);

/** Sales split by order channel and dining type. */
reportRouter.get(
  '/channels',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });
    const where = {
      restaurantId: req.restaurantId!,
      status: { in: CLOSED },
      createdAt: { gte: start, lte: end },
    };

    const [byChannel, byType] = await Promise.all([
      prisma.order.groupBy({ by: ['channel'], where, _sum: { totalCents: true }, _count: true }),
      prisma.order.groupBy({ by: ['type'], where, _sum: { totalCents: true }, _count: true }),
    ]);

    ok(res, {
      byChannel: byChannel.map((r) => ({
        channel: r.channel,
        orders: r._count,
        salesCents: r._sum.totalCents ?? 0,
      })),
      byType: byType.map((r) => ({
        type: r.type,
        orders: r._count,
        salesCents: r._sum.totalCents ?? 0,
      })),
    });
  }),
);

/** Labor hours and cost against sales, per employee. */
reportRouter.get(
  '/labor',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });

    const [entries, sales] = await Promise.all([
      prisma.timeEntry.findMany({
        where: { restaurantId: req.restaurantId!, clockInAt: { gte: start, lte: end } },
        include: { user: { select: { id: true, firstName: true, lastName: true } } },
      }),
      prisma.order.aggregate({
        where: {
          restaurantId: req.restaurantId!,
          status: { in: CLOSED },
          createdAt: { gte: start, lte: end },
        },
        _sum: { totalCents: true },
      }),
    ]);

    const byUser = new Map<
      string,
      { userId: string; name: string; hours: number; laborCostCents: number; tipsCents: number }
    >();

    for (const entry of entries) {
      const end2 = entry.clockOutAt ?? new Date();
      const hours =
        Math.max(0, (end2.getTime() - entry.clockInAt.getTime()) / 3_600_000 - entry.breakMinutes / 60);
      const record = byUser.get(entry.userId) ?? {
        userId: entry.userId,
        name: `${entry.user.firstName} ${entry.user.lastName}`,
        hours: 0,
        laborCostCents: 0,
        tipsCents: 0,
      };
      record.hours += hours;
      record.laborCostCents += Math.round(hours * (entry.hourlyRateCents ?? 0));
      record.tipsCents += entry.declaredTipsCents;
      byUser.set(entry.userId, record);
    }

    const rows = [...byUser.values()].map((r) => ({ ...r, hours: Math.round(r.hours * 100) / 100 }));
    const totalLabor = rows.reduce((s, r) => s + r.laborCostCents, 0);
    const totalSales = sales._sum.totalCents ?? 0;

    ok(res, {
      employees: rows.sort((a, b) => b.hours - a.hours),
      totals: {
        hours: Math.round(rows.reduce((s, r) => s + r.hours, 0) * 100) / 100,
        laborCostCents: totalLabor,
        salesCents: totalSales,
        laborPercent: totalSales > 0 ? Math.round((totalLabor / totalSales) * 1000) / 10 : 0,
      },
    });
  }),
);

/** Per-server sales, checks and average check. */
reportRouter.get(
  '/servers',
  validate({ query: rangeQuery }),
  asyncHandler(async (req, res) => {
    const { start, end } = resolveRange(req.query as { from?: Date; to?: Date });

    const rows = await prisma.order.groupBy({
      by: ['serverId'],
      where: {
        restaurantId: req.restaurantId!,
        status: { in: CLOSED },
        createdAt: { gte: start, lte: end },
        serverId: { not: null },
      },
      _sum: { totalCents: true, tipCents: true, guestCount: true },
      _count: true,
    });

    const users = await prisma.user.findMany({
      where: { id: { in: rows.map((r) => r.serverId!).filter(Boolean) } },
      select: { id: true, firstName: true, lastName: true },
    });
    const nameById = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));

    ok(
      res,
      rows
        .map((r) => ({
          serverId: r.serverId,
          name: nameById.get(r.serverId!) ?? 'Unassigned',
          checks: r._count,
          salesCents: r._sum.totalCents ?? 0,
          tipsCents: r._sum.tipCents ?? 0,
          guests: r._sum.guestCount ?? 0,
          averageCheckCents: r._count > 0 ? Math.round((r._sum.totalCents ?? 0) / r._count) : 0,
        }))
        .sort((a, b) => b.salesCents - a.salesCents),
    );
  }),
);
