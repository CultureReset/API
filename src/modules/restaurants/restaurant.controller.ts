import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';
import { seedStarterRestaurant } from './restaurant.defaults';

export const restaurantRouter = Router();

const serviceModels = [
  'FULL_SERVICE',
  'QUICK_SERVICE',
  'CAFE_BAKERY',
  'BAR_NIGHTCLUB',
  'PIZZA',
  'FOOD_TRUCK',
  'FINE_DINING',
  'RETAIL',
] as const;

const upsertSchema = z.object({
  name: z.string().trim().min(1).max(120),
  serviceModel: z.enum(serviceModels).default('FULL_SERVICE'),
  description: z.string().max(1000).nullish(),
  email: z.string().email().nullish(),
  phone: z.string().max(32).nullish(),
  addressLine1: z.string().max(160).nullish(),
  addressLine2: z.string().max(160).nullish(),
  city: z.string().max(80).nullish(),
  state: z.string().max(40).nullish(),
  postalCode: z.string().max(20).nullish(),
  country: z.string().max(2).default('US'),
  timezone: z.string().max(64).default('America/New_York'),
});

const patchSchema = upsertSchema.partial().extend({
  logoUrl: z.string().url().nullish(),
  heroImageUrl: z.string().url().nullish(),
  status: z.enum(['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED']).optional(),
  onlineOrderingEnabled: z.boolean().optional(),
  deliveryEnabled: z.boolean().optional(),
  curbsideEnabled: z.boolean().optional(),
  tippingEnabled: z.boolean().optional(),
  defaultPrepMinutes: z.number().int().min(0).max(240).optional(),
  deliveryFeeCents: z.number().int().min(0).optional(),
  deliveryMinimumCents: z.number().int().min(0).optional(),
  autoGratuityPercent: z.number().min(0).max(100).nullish(),
  autoGratuityPartySize: z.number().int().min(0).max(50).nullish(),
});

const hoursSchema = z.object({
  hours: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(0).max(6),
        opensAt: z.string().regex(/^\d{2}:\d{2}$/),
        closesAt: z.string().regex(/^\d{2}:\d{2}$/),
        isClosed: z.boolean().default(false),
      }),
    )
    .max(7),
});

function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'location';
}

/** Locations the signed-in user can access. */
restaurantRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const memberships = await prisma.membership.findMany({
      where: { userId: req.user!.id },
      select: {
        role: true,
        restaurant: {
          include: { _count: { select: { orders: true, memberships: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    ok(res, memberships.map((m) => ({ ...m.restaurant, role: m.role })));
  }),
);

restaurantRouter.post(
  '/',
  requireAuth,
  validate({ body: upsertSchema }),
  asyncHandler(async (req, res) => {
    // Only owners/admins of an existing location may add another one.
    const elevated = await prisma.membership.findFirst({
      where: { userId: req.user!.id, role: { in: [Role.OWNER, Role.ADMIN] } },
    });
    if (!elevated) throw ApiError.forbidden('Only owners and admins can add locations');

    let slug = slugify(req.body.name);
    if (await prisma.restaurant.findUnique({ where: { slug } })) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }

    const restaurant = await prisma.$transaction(async (tx) => {
      const created = await tx.restaurant.create({
        data: { ...req.body, slug, organizationId: req.user!.organizationId, status: 'ONBOARDING' },
      });
      await tx.membership.create({
        data: { userId: req.user!.id, restaurantId: created.id, role: Role.OWNER },
      });
      await seedStarterRestaurant(tx, created.id, req.body.serviceModel);
      return created;
    });

    ok(res, restaurant, 201);
  }),
);

restaurantRouter.get(
  '/current',
  requireAuth,
  resolveRestaurant,
  asyncHandler(async (req, res) => {
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: req.restaurantId! },
      include: { hours: { orderBy: { dayOfWeek: 'asc' } } },
    });
    ok(res, { ...restaurant, role: req.role });
  }),
);

restaurantRouter.patch(
  '/current',
  requireAuth,
  resolveRestaurant,
  requireRole(Role.MANAGER),
  validate({ body: patchSchema }),
  asyncHandler(async (req, res) => {
    const restaurant = await prisma.restaurant.update({
      where: { id: req.restaurantId! },
      data: req.body,
      include: { hours: { orderBy: { dayOfWeek: 'asc' } } },
    });
    ok(res, restaurant);
  }),
);

restaurantRouter.put(
  '/current/hours',
  requireAuth,
  resolveRestaurant,
  requireRole(Role.MANAGER),
  validate({ body: hoursSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.restaurantId!;
    await prisma.$transaction([
      prisma.businessHour.deleteMany({ where: { restaurantId } }),
      prisma.businessHour.createMany({
        data: req.body.hours.map((h: Record<string, unknown>) => ({ ...h, restaurantId })),
      }),
    ]);
    ok(res, await prisma.businessHour.findMany({ where: { restaurantId }, orderBy: { dayOfWeek: 'asc' } }));
  }),
);

restaurantRouter.delete(
  '/:restaurantId',
  requireAuth,
  resolveRestaurant,
  requireRole(Role.OWNER),
  asyncHandler(async (req, res) => {
    await prisma.restaurant.delete({ where: { id: req.restaurantId! } });
    ok(res, { success: true });
  }),
);
