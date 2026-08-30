import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok, pageMeta, paginated, parsePagination } from '../../lib/http';
import { randomToken } from '../../lib/jwt';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';
import { orderInclude, recalculateOrder } from '../orders/order.service';

export const paymentRouter = Router();
paymentRouter.use(requireAuth, resolveRestaurant);

const methods = ['CARD', 'CASH', 'GIFT_CARD', 'HOUSE_ACCOUNT', 'EXTERNAL', 'OTHER'] as const;

const paySchema = z.object({
  orderId: z.string().min(1),
  method: z.enum(methods).default('CARD'),
  amountCents: z.number().int().min(1).max(100_000_000),
  tipCents: z.number().int().min(0).max(100_000_000).default(0),
  cardBrand: z.string().max(20).nullish(),
  cardLast4: z.string().regex(/^\d{4}$/).nullish(),
  giftCardCode: z.string().max(40).nullish(),
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(25),
  method: z.enum([...methods, 'ALL']).default('ALL'),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

paymentRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const { page, perPage, skip, take } = parsePagination(req.query);

    const where = {
      restaurantId: req.restaurantId!,
      ...(q.method !== 'ALL' ? { method: q.method } : {}),
      ...(q.from || q.to
        ? { processedAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
        : {}),
    };

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take,
        orderBy: { processedAt: 'desc' },
        include: {
          refunds: true,
          order: { select: { id: true, orderNumber: true, type: true, channel: true, guestName: true } },
        },
      }),
      prisma.payment.count({ where }),
    ]);

    paginated(res, payments, pageMeta(page, perPage, total));
  }),
);

/**
 * Records a tender against a check. This is a ledger entry, not a card
 * authorization — swap `simulateAuthorization` for the gateway integration
 * when card processing is wired up.
 */
paymentRouter.post(
  '/',
  validate({ body: paySchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof paySchema>;

    const order = await prisma.order.findFirst({
      where: { id: body.orderId, restaurantId: req.restaurantId! },
      include: { payments: true },
    });
    if (!order) throw ApiError.notFound('Order not found');
    if (order.status === 'CANCELED') throw ApiError.conflict('This order was canceled');

    const alreadyPaid = order.payments
      .filter((p) => p.status === 'CAPTURED' || p.status === 'PARTIALLY_REFUNDED')
      .reduce((sum, p) => sum + p.amountCents - p.refundedCents, 0);
    const balance = order.totalCents - alreadyPaid;

    if (balance <= 0) throw ApiError.conflict('This check is already paid in full');
    if (body.amountCents > balance) {
      throw ApiError.badRequest(
        `That is more than the ${(balance / 100).toFixed(2)} balance remaining on this check`,
      );
    }

    let giftCardId: string | null = null;
    if (body.method === 'GIFT_CARD') {
      if (!body.giftCardCode) throw ApiError.badRequest('Enter the gift card number');
      const card = await prisma.giftCard.findUnique({ where: { code: body.giftCardCode } });
      if (!card || !card.isActive) throw ApiError.notFound('That gift card was not found');
      if (card.balanceCents < body.amountCents + body.tipCents) {
        throw ApiError.badRequest('That gift card does not have enough remaining balance');
      }
      giftCardId = card.id;
    }

    const payment = await prisma.$transaction(async (tx) => {
      const created = await tx.payment.create({
        data: {
          restaurantId: req.restaurantId!,
          orderId: order.id,
          method: body.method,
          status: 'CAPTURED',
          amountCents: body.amountCents,
          tipCents: body.tipCents,
          cardBrand: body.method === 'CARD' ? body.cardBrand ?? 'VISA' : null,
          cardLast4: body.method === 'CARD' ? body.cardLast4 ?? '4242' : null,
          authCode: body.method === 'CARD' ? randomToken(3).toUpperCase() : null,
          reference: `PMT-${randomToken(8).toUpperCase()}`,
        },
      });

      if (giftCardId) {
        await tx.giftCard.update({
          where: { id: giftCardId },
          data: { balanceCents: { decrement: body.amountCents + body.tipCents } },
        });
      }

      const paidNow = alreadyPaid + body.amountCents;
      if (paidNow >= order.totalCents) {
        await tx.order.update({
          where: { id: order.id },
          data: { status: 'COMPLETED', fulfillment: 'FULFILLED', closedAt: new Date() },
        });
        if (order.tableId) {
          await tx.restaurantTable.update({ where: { id: order.tableId }, data: { status: 'DIRTY' } });
        }
        if (order.customerId) {
          await tx.customer.update({
            where: { id: order.customerId },
            data: {
              visitCount: { increment: 1 },
              totalSpentCents: { increment: order.totalCents },
              loyaltyPoints: { increment: Math.floor(order.totalCents / 100) },
              lastVisitAt: new Date(),
            },
          });
        }
      }

      return created;
    });

    await recalculateOrder(order.id);
    const updated = await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude });
    ok(res, { payment, order: updated }, 201);
  }),
);

paymentRouter.post(
  '/:id/refund',
  requireRole(Role.MANAGER),
  validate({
    body: z.object({
      amountCents: z.number().int().min(1).max(100_000_000).optional(),
      reason: z.string().max(300).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const payment = await prisma.payment.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
      include: { refunds: true },
    });
    if (!payment) throw ApiError.notFound('Payment not found');

    const refundable = payment.amountCents + payment.tipCents - payment.refundedCents;
    if (refundable <= 0) throw ApiError.conflict('This payment has already been fully refunded');

    const amountCents = req.body.amountCents ?? refundable;
    if (amountCents > refundable) {
      throw ApiError.badRequest(`At most ${(refundable / 100).toFixed(2)} can be refunded`);
    }

    const refundedTotal = payment.refundedCents + amountCents;

    await prisma.$transaction([
      prisma.refund.create({
        data: { paymentId: payment.id, amountCents, reason: req.body.reason },
      }),
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          refundedCents: refundedTotal,
          status: refundedTotal >= payment.amountCents + payment.tipCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        },
      }),
      prisma.order.update({
        where: { id: payment.orderId },
        data: { refundedCents: { increment: amountCents }, status: 'REFUNDED' },
      }),
    ]);

    ok(res, await recalculateOrder(payment.orderId));
  }),
);

/** Adjusts the tip on a card payment, e.g. from a signed slip at close-out. */
paymentRouter.patch(
  '/:id/tip',
  validate({ body: z.object({ tipCents: z.number().int().min(0).max(100_000_000) }) }),
  asyncHandler(async (req, res) => {
    const payment = await prisma.payment.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!payment) throw ApiError.notFound('Payment not found');
    if (payment.status === 'REFUNDED') throw ApiError.conflict('This payment was refunded');

    const updated = await prisma.payment.update({
      where: { id: payment.id },
      data: { tipCents: req.body.tipCents },
    });
    await recalculateOrder(payment.orderId);
    ok(res, updated);
  }),
);
