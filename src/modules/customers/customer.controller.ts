import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok, pageMeta, paginated, parsePagination } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';

export const customerRouter = Router();
customerRouter.use(requireAuth, resolveRestaurant);

const customerSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().toLowerCase().email().nullish(),
  phone: z.string().trim().max(32).nullish(),
  birthday: z.coerce.date().nullish(),
  notes: z.string().max(2000).nullish(),
  marketingOptIn: z.boolean().default(false),
});

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(120).optional(),
  sort: z.enum(['recent', 'spend', 'visits', 'name']).default('recent'),
  marketingOnly: z.coerce.boolean().optional(),
});

const orderBy = {
  recent: { lastVisitAt: 'desc' as const },
  spend: { totalSpentCents: 'desc' as const },
  visits: { visitCount: 'desc' as const },
  name: { firstName: 'asc' as const },
};

customerRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const { page, perPage, skip, take } = parsePagination(req.query);

    const where = {
      organizationId: req.user!.organizationId,
      ...(q.marketingOnly ? { marketingOptIn: true } : {}),
      ...(q.search
        ? {
            OR: [
              { firstName: { contains: q.search, mode: 'insensitive' as const } },
              { lastName: { contains: q.search, mode: 'insensitive' as const } },
              { email: { contains: q.search, mode: 'insensitive' as const } },
              { phone: { contains: q.search } },
            ],
          }
        : {}),
    };

    const [customers, total] = await Promise.all([
      prisma.customer.findMany({ where, skip, take, orderBy: orderBy[q.sort] }),
      prisma.customer.count({ where }),
    ]);

    paginated(res, customers, pageMeta(page, perPage, total));
  }),
);

customerRouter.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const organizationId = req.user!.organizationId;
    const [total, optedIn, aggregate, repeat] = await Promise.all([
      prisma.customer.count({ where: { organizationId } }),
      prisma.customer.count({ where: { organizationId, marketingOptIn: true } }),
      prisma.customer.aggregate({
        where: { organizationId },
        _sum: { totalSpentCents: true },
        _avg: { totalSpentCents: true },
      }),
      prisma.customer.count({ where: { organizationId, visitCount: { gt: 1 } } }),
    ]);

    ok(res, {
      total,
      optedIn,
      repeatGuests: repeat,
      repeatRate: total ? Math.round((repeat / total) * 100) : 0,
      lifetimeValueCents: aggregate._sum.totalSpentCents ?? 0,
      averageSpendCents: Math.round(aggregate._avg.totalSpentCents ?? 0),
    });
  }),
);

customerRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const customer = await prisma.customer.findFirst({
      where: { id: req.params.id, organizationId: req.user!.organizationId },
      include: {
        orders: {
          take: 25,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            orderNumber: true,
            totalCents: true,
            status: true,
            type: true,
            createdAt: true,
          },
        },
        giftCards: true,
      },
    });
    if (!customer) throw ApiError.notFound('Guest not found');
    ok(res, customer);
  }),
);

customerRouter.post(
  '/',
  validate({ body: customerSchema }),
  asyncHandler(async (req, res) => {
    const customer = await prisma.customer.create({
      data: { ...req.body, organizationId: req.user!.organizationId },
    });
    ok(res, customer, 201);
  }),
);

customerRouter.patch(
  '/:id',
  validate({ body: customerSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.customer.findFirst({
      where: { id: req.params.id, organizationId: req.user!.organizationId },
    });
    if (!exists) throw ApiError.notFound('Guest not found');
    ok(res, await prisma.customer.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

customerRouter.delete(
  '/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const exists = await prisma.customer.findFirst({
      where: { id: req.params.id, organizationId: req.user!.organizationId },
    });
    if (!exists) throw ApiError.notFound('Guest not found');
    await prisma.customer.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

customerRouter.post(
  '/:id/loyalty',
  validate({ body: z.object({ points: z.number().int().min(-100000).max(100000) }) }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.customer.findFirst({
      where: { id: req.params.id, organizationId: req.user!.organizationId },
    });
    if (!exists) throw ApiError.notFound('Guest not found');
    if (exists.loyaltyPoints + req.body.points < 0) {
      throw ApiError.badRequest('That would take the balance below zero');
    }
    ok(
      res,
      await prisma.customer.update({
        where: { id: req.params.id },
        data: { loyaltyPoints: { increment: req.body.points } },
      }),
    );
  }),
);
