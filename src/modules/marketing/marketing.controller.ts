import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok } from '../../lib/http';
import { randomToken } from '../../lib/jwt';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';

export const marketingRouter = Router();
marketingRouter.use(requireAuth, resolveRestaurant);

const manager = requireRole(Role.MANAGER);

const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: z.enum(['EMAIL', 'SMS', 'PUSH']).default('EMAIL'),
  subject: z.string().max(200).nullish(),
  body: z.string().max(10_000).nullish(),
  audience: z.enum(['ALL', 'LOYALTY', 'LAPSED', 'NEW', 'TOP_SPENDERS']).default('ALL'),
  status: z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'COMPLETED']).default('DRAFT'),
  scheduledFor: z.coerce.date().nullish(),
});

marketingRouter.get(
  '/campaigns',
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.campaign.findMany({
        where: { restaurantId: req.restaurantId! },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }),
);

marketingRouter.post(
  '/campaigns',
  manager,
  validate({ body: campaignSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.campaign.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

marketingRouter.patch(
  '/campaigns/:id',
  manager,
  validate({ body: campaignSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.campaign.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Campaign not found');
    ok(res, await prisma.campaign.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

marketingRouter.delete(
  '/campaigns/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.campaign.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Campaign not found');
    await prisma.campaign.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

/**
 * Marks a campaign as sent and snapshots the audience size.
 * There is no mail transport wired up yet — plug the provider in here.
 */
marketingRouter.post(
  '/campaigns/:id/send',
  manager,
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!campaign) throw ApiError.notFound('Campaign not found');
    if (campaign.sentAt) throw ApiError.conflict('This campaign has already been sent');

    const audienceWhere = {
      organizationId: req.user!.organizationId,
      marketingOptIn: true,
      ...(campaign.audience === 'LOYALTY' ? { loyaltyPoints: { gt: 0 } } : {}),
      ...(campaign.audience === 'NEW' ? { visitCount: { lte: 1 } } : {}),
      ...(campaign.audience === 'TOP_SPENDERS' ? { totalSpentCents: { gte: 25_000 } } : {}),
      ...(campaign.audience === 'LAPSED'
        ? { lastVisitAt: { lt: new Date(Date.now() - 60 * 86_400_000) } }
        : {}),
    };

    const recipients = await prisma.customer.count({ where: audienceWhere });

    ok(
      res,
      await prisma.campaign.update({
        where: { id: campaign.id },
        data: { status: 'COMPLETED', sentAt: new Date(), recipients },
      }),
    );
  }),
);

// ---- Gift cards ----

marketingRouter.get(
  '/gift-cards',
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.giftCard.findMany({
        where: { organizationId: req.user!.organizationId },
        orderBy: { createdAt: 'desc' },
        include: { customer: { select: { id: true, firstName: true, lastName: true, email: true } } },
      }),
    );
  }),
);

marketingRouter.post(
  '/gift-cards',
  validate({
    body: z.object({
      amountCents: z.number().int().min(100).max(100_000_000),
      customerId: z.string().nullish(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const code = `GC-${randomToken(6).toUpperCase()}`;
    ok(
      res,
      await prisma.giftCard.create({
        data: {
          organizationId: req.user!.organizationId,
          customerId: req.body.customerId ?? undefined,
          code,
          balanceCents: req.body.amountCents,
          initialCents: req.body.amountCents,
        },
      }),
      201,
    );
  }),
);

marketingRouter.post(
  '/gift-cards/:id/reload',
  validate({ body: z.object({ amountCents: z.number().int().min(100).max(100_000_000) }) }),
  asyncHandler(async (req, res) => {
    const card = await prisma.giftCard.findFirst({
      where: { id: req.params.id, organizationId: req.user!.organizationId },
    });
    if (!card) throw ApiError.notFound('Gift card not found');
    ok(
      res,
      await prisma.giftCard.update({
        where: { id: card.id },
        data: { balanceCents: { increment: req.body.amountCents }, isActive: true },
      }),
    );
  }),
);
