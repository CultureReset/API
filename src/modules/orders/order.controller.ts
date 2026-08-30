import { Router } from 'express';
import { Role, type OrderStatus } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok, pageMeta, paginated, parsePagination } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';
import {
  nextOrderNumber,
  orderInclude,
  priceOrder,
  recalculateOrder,
  type DraftLine,
} from './order.service';

export const orderRouter = Router();
orderRouter.use(requireAuth, resolveRestaurant);

const channels = ['POS', 'ONLINE', 'KIOSK', 'MOBILE_APP', 'PHONE', 'THIRD_PARTY', 'CATERING'] as const;
const types = ['DINE_IN', 'TAKEOUT', 'DELIVERY', 'CURBSIDE', 'DRIVE_THRU'] as const;
const statuses = ['DRAFT', 'OPEN', 'SENT', 'IN_PROGRESS', 'READY', 'COMPLETED', 'CANCELED', 'REFUNDED'] as const;
const fulfillments = ['UNFULFILLED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'FULFILLED', 'CANCELED'] as const;

/** Checks that are still live on the floor. */
const OPEN_STATUSES: OrderStatus[] = ['OPEN', 'SENT', 'IN_PROGRESS', 'READY'];

const lineSchema = z.object({
  menuItemId: z.string().min(1),
  quantity: z.number().int().min(1).max(999).default(1),
  notes: z.string().max(500).nullish(),
  seatNumber: z.number().int().min(0).max(50).nullish(),
  course: z.string().max(40).nullish(),
  modifierIds: z.array(z.string()).max(30).default([]),
});

const createSchema = z.object({
  channel: z.enum(channels).default('POS'),
  type: z.enum(types).default('DINE_IN'),
  diningOptionId: z.string().nullish(),
  tableId: z.string().nullish(),
  customerId: z.string().nullish(),
  guestCount: z.number().int().min(1).max(100).default(1),
  guestName: z.string().max(120).nullish(),
  guestPhone: z.string().max(32).nullish(),
  guestEmail: z.string().email().nullish(),
  notes: z.string().max(1000).nullish(),
  deliveryAddress: z.string().max(300).nullish(),
  scheduledFor: z.coerce.date().nullish(),
  discountIds: z.array(z.string()).max(10).default([]),
  items: z.array(lineSchema).min(1, 'Add at least one item').max(200),
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(25),
  status: z.enum([...statuses, 'ALL']).default('ALL'),
  channel: z.enum([...channels, 'ALL']).default('ALL'),
  type: z.enum([...types, 'ALL']).default('ALL'),
  search: z.string().trim().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  openOnly: z.coerce.boolean().optional(),
});

async function loadOrder(restaurantId: string, id: string) {
  const order = await prisma.order.findFirst({
    where: { id, restaurantId },
    include: orderInclude,
  });
  if (!order) throw ApiError.notFound('Order not found');
  return order;
}

orderRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const { page, perPage, skip, take } = parsePagination(req.query);

    const where = {
      restaurantId: req.restaurantId!,
      ...(q.status !== 'ALL' ? { status: q.status } : {}),
      ...(q.channel !== 'ALL' ? { channel: q.channel } : {}),
      ...(q.type !== 'ALL' ? { type: q.type } : {}),
      ...(q.openOnly ? { status: { in: OPEN_STATUSES } } : {}),
      ...(q.from || q.to
        ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
        : {}),
      ...(q.search
        ? {
            OR: [
              ...(Number.isFinite(Number(q.search)) ? [{ orderNumber: Number(q.search) }] : []),
              { guestName: { contains: q.search, mode: 'insensitive' as const } },
              { guestPhone: { contains: q.search } },
              { guestEmail: { contains: q.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [orders, total] = await Promise.all([
      prisma.order.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, include: orderInclude }),
      prisma.order.count({ where }),
    ]);

    paginated(res, orders, pageMeta(page, perPage, total));
  }),
);

/** Live kitchen queue, oldest ticket first. */
orderRouter.get(
  '/kitchen',
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: {
        restaurantId: req.restaurantId!,
        status: { in: ['SENT', 'IN_PROGRESS', 'READY'] as OrderStatus[] },
      },
      orderBy: { openedAt: 'asc' },
      include: orderInclude,
    });
    ok(res, orders);
  }),
);

/** Price a cart without persisting it — used by the POS and online checkout. */
orderRouter.post(
  '/quote',
  validate({
    body: z.object({
      items: z.array(lineSchema).max(200),
      discountIds: z.array(z.string()).max(10).default([]),
      guestCount: z.number().int().min(1).max(100).default(1),
    }),
  }),
  asyncHandler(async (req, res) => {
    const quote = await priceOrder(req.restaurantId!, req.body.items as DraftLine[], {
      discountIds: req.body.discountIds,
      guestCount: req.body.guestCount,
    });
    ok(res, quote);
  }),
);

orderRouter.post(
  '/',
  validate({ body: createSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createSchema>;
    const restaurantId = req.restaurantId!;

    const quote = await priceOrder(restaurantId, body.items as DraftLine[], {
      discountIds: body.discountIds,
      guestCount: body.guestCount,
    });

    const order = await prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          restaurantId,
          orderNumber: await nextOrderNumber(tx, restaurantId),
          channel: body.channel,
          type: body.type,
          status: 'OPEN',
          diningOptionId: body.diningOptionId ?? undefined,
          tableId: body.tableId ?? undefined,
          serverId: req.user!.id,
          customerId: body.customerId ?? undefined,
          guestCount: body.guestCount,
          guestName: body.guestName ?? undefined,
          guestPhone: body.guestPhone ?? undefined,
          guestEmail: body.guestEmail ?? undefined,
          notes: body.notes ?? undefined,
          deliveryAddress: body.deliveryAddress ?? undefined,
          scheduledFor: body.scheduledFor ?? undefined,
          subtotalCents: quote.subtotalCents,
          discountCents: quote.discountCents,
          serviceChargeCents: quote.serviceChargeCents,
          taxCents: quote.taxCents,
          totalCents: quote.totalCents,
          items: {
            create: quote.lines.map((line) => ({
              menuItemId: line.menuItemId,
              name: line.name,
              quantity: line.quantity,
              unitPriceCents: line.unitPriceCents,
              modifiersCents: line.modifiersCents,
              taxCents: line.taxCents,
              totalCents: line.totalCents,
              notes: line.notes,
              seatNumber: line.seatNumber,
              course: line.course,
              modifiers: {
                create: line.modifiers.map((m) => ({
                  modifierId: m.modifierId,
                  name: m.name,
                  priceCents: m.priceCents,
                })),
              },
            })),
          },
          discounts: {
            create: quote.appliedDiscounts.map((d) => ({
              discountId: d.discountId,
              name: d.name,
              amountCents: d.amountCents,
            })),
          },
        },
        include: orderInclude,
      });

      if (body.tableId) {
        await tx.restaurantTable.update({ where: { id: body.tableId }, data: { status: 'SEATED' } });
      }

      return created;
    });

    ok(res, order, 201);
  }),
);

orderRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    ok(res, await loadOrder(req.restaurantId!, req.params.id));
  }),
);

orderRouter.patch(
  '/:id',
  validate({
    body: z.object({
      status: z.enum(statuses).optional(),
      fulfillment: z.enum(fulfillments).optional(),
      notes: z.string().max(1000).nullish(),
      guestCount: z.number().int().min(1).max(100).optional(),
      guestName: z.string().max(120).nullish(),
      guestPhone: z.string().max(32).nullish(),
      tableId: z.string().nullish(),
      customerId: z.string().nullish(),
      scheduledFor: z.coerce.date().nullish(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const existing = await loadOrder(req.restaurantId!, req.params.id);
    if (existing.status === 'COMPLETED' && req.body.status && req.body.status !== 'REFUNDED') {
      throw ApiError.conflict('This order is already closed');
    }

    const order = await prisma.order.update({
      where: { id: req.params.id },
      data: {
        ...req.body,
        ...(req.body.status === 'COMPLETED' ? { closedAt: new Date() } : {}),
      },
      include: orderInclude,
    });
    ok(res, order);
  }),
);

/** Adds lines to an open check. */
orderRouter.post(
  '/:id/items',
  validate({ body: z.object({ items: z.array(lineSchema).min(1).max(100) }) }),
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    if (order.status === 'COMPLETED' || order.status === 'CANCELED') {
      throw ApiError.conflict('This check is already closed');
    }

    const quote = await priceOrder(req.restaurantId!, req.body.items as DraftLine[], {
      guestCount: order.guestCount,
    });

    await prisma.$transaction(
      quote.lines.map((line) =>
        prisma.orderItem.create({
          data: {
            orderId: order.id,
            menuItemId: line.menuItemId,
            name: line.name,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            modifiersCents: line.modifiersCents,
            taxCents: line.taxCents,
            totalCents: line.totalCents,
            notes: line.notes,
            seatNumber: line.seatNumber,
            course: line.course,
            modifiers: {
              create: line.modifiers.map((m) => ({
                modifierId: m.modifierId,
                name: m.name,
                priceCents: m.priceCents,
              })),
            },
          },
        }),
      ),
    );

    ok(res, await recalculateOrder(order.id));
  }),
);

/** Voids a line. Managers only, since it removes revenue from the check. */
orderRouter.delete(
  '/:id/items/:itemId',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    const item = order.items.find((i) => i.id === req.params.itemId);
    if (!item) throw ApiError.notFound('That line is not on this check');

    await prisma.orderItem.update({ where: { id: item.id }, data: { voided: true } });
    ok(res, await recalculateOrder(order.id));
  }),
);

/** Fires the check to the kitchen. */
orderRouter.post(
  '/:id/send',
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    await prisma.$transaction([
      prisma.orderItem.updateMany({
        where: { orderId: order.id, sentAt: null, voided: false },
        data: { sentAt: new Date() },
      }),
      prisma.order.update({
        where: { id: order.id },
        data: { status: 'SENT', fulfillment: 'PREPARING' },
      }),
    ]);
    ok(res, await loadOrder(req.restaurantId!, order.id));
  }),
);

orderRouter.post(
  '/:id/discounts',
  requireRole(Role.MANAGER),
  validate({ body: z.object({ discountId: z.string().min(1) }) }),
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    const discount = await prisma.discount.findFirst({
      where: { id: req.body.discountId, restaurantId: req.restaurantId!, isActive: true },
    });
    if (!discount) throw ApiError.notFound('Discount not found');

    const base = order.subtotalCents - order.discountCents;
    const amountCents =
      discount.type === 'PERCENT'
        ? Math.round((base * discount.amount) / 100)
        : Math.min(discount.amount, base);
    if (amountCents <= 0) throw ApiError.badRequest('That discount would not change the total');

    await prisma.orderDiscount.create({
      data: { orderId: order.id, discountId: discount.id, name: discount.name, amountCents },
    });
    ok(res, await recalculateOrder(order.id));
  }),
);

orderRouter.delete(
  '/:id/discounts/:discountId',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    await prisma.orderDiscount.deleteMany({ where: { id: req.params.discountId, orderId: order.id } });
    ok(res, await recalculateOrder(order.id));
  }),
);

orderRouter.post(
  '/:id/cancel',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const order = await loadOrder(req.restaurantId!, req.params.id);
    if (order.paidCents > 0) throw ApiError.conflict('Refund the payments before canceling this order');

    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: { status: 'CANCELED', fulfillment: 'CANCELED', closedAt: new Date() },
      });
      if (order.tableId) {
        await tx.restaurantTable.update({ where: { id: order.tableId }, data: { status: 'DIRTY' } });
      }
    });

    ok(res, await loadOrder(req.restaurantId!, order.id));
  }),
);
