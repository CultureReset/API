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

export const settingsRouter = Router();
settingsRouter.use(requireAuth, resolveRestaurant);

const manager = requireRole(Role.MANAGER);

/** Everything the settings screens and the POS need in one payload. */
settingsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const restaurantId = req.restaurantId!;
    const [taxRates, diningOptions, discounts, serviceCharges, hours] = await Promise.all([
      prisma.taxRate.findMany({ where: { restaurantId }, orderBy: { name: 'asc' } }),
      prisma.diningOption.findMany({ where: { restaurantId }, orderBy: { name: 'asc' } }),
      prisma.discount.findMany({ where: { restaurantId }, orderBy: { name: 'asc' } }),
      prisma.serviceCharge.findMany({ where: { restaurantId }, orderBy: { name: 'asc' } }),
      prisma.businessHour.findMany({ where: { restaurantId }, orderBy: { dayOfWeek: 'asc' } }),
    ]);
    ok(res, { taxRates, diningOptions, discounts, serviceCharges, hours });
  }),
);

// ---- Tax rates ----

const taxSchema = z.object({
  name: z.string().trim().min(1).max(60),
  ratePercent: z.number().min(0).max(100),
  isDefault: z.boolean().default(false),
});

settingsRouter.post(
  '/tax-rates',
  manager,
  validate({ body: taxSchema }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.restaurantId!;
    const rate = await prisma.$transaction(async (tx) => {
      if (req.body.isDefault) {
        await tx.taxRate.updateMany({ where: { restaurantId }, data: { isDefault: false } });
      }
      return tx.taxRate.create({ data: { ...req.body, restaurantId } });
    });
    ok(res, rate, 201);
  }),
);

settingsRouter.patch(
  '/tax-rates/:id',
  manager,
  validate({ body: taxSchema.partial() }),
  asyncHandler(async (req, res) => {
    const restaurantId = req.restaurantId!;
    const exists = await prisma.taxRate.findFirst({ where: { id: req.params.id, restaurantId } });
    if (!exists) throw ApiError.notFound('Tax rate not found');

    const rate = await prisma.$transaction(async (tx) => {
      if (req.body.isDefault) {
        await tx.taxRate.updateMany({ where: { restaurantId }, data: { isDefault: false } });
      }
      return tx.taxRate.update({ where: { id: req.params.id }, data: req.body });
    });
    ok(res, rate);
  }),
);

settingsRouter.delete(
  '/tax-rates/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.taxRate.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Tax rate not found');
    await prisma.taxRate.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Dining options ----

const diningSchema = z.object({
  name: z.string().trim().min(1).max(60),
  orderType: z.enum(['DINE_IN', 'TAKEOUT', 'DELIVERY', 'CURBSIDE', 'DRIVE_THRU']).default('DINE_IN'),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

settingsRouter.post(
  '/dining-options',
  manager,
  validate({ body: diningSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.diningOption.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

settingsRouter.patch(
  '/dining-options/:id',
  manager,
  validate({ body: diningSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.diningOption.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Dining option not found');
    ok(res, await prisma.diningOption.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

settingsRouter.delete(
  '/dining-options/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.diningOption.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Dining option not found');
    await prisma.diningOption.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Discounts ----

const discountSchema = z.object({
  name: z.string().trim().min(1).max(60),
  code: z.string().trim().max(40).nullish(),
  type: z.enum(['PERCENT', 'FIXED_AMOUNT']).default('PERCENT'),
  scope: z.enum(['CHECK', 'ITEM']).default('CHECK'),
  amount: z.number().min(0).max(1_000_000),
  isActive: z.boolean().default(true),
  requiresManager: z.boolean().default(false),
  startsAt: z.coerce.date().nullish(),
  endsAt: z.coerce.date().nullish(),
});

settingsRouter.post(
  '/discounts',
  manager,
  validate({ body: discountSchema }),
  asyncHandler(async (req, res) => {
    if (req.body.type === 'PERCENT' && req.body.amount > 100) {
      throw ApiError.badRequest('A percentage discount cannot be more than 100%');
    }
    ok(res, await prisma.discount.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

settingsRouter.patch(
  '/discounts/:id',
  manager,
  validate({ body: discountSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.discount.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Discount not found');
    ok(res, await prisma.discount.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

settingsRouter.delete(
  '/discounts/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.discount.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Discount not found');
    await prisma.discount.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Service charges ----

const serviceChargeFields = z.object({
  name: z.string().trim().min(1).max(60),
  percent: z.number().min(0).max(100).nullish(),
  amountCents: z.number().int().min(0).max(10_000_000).nullish(),
  isTaxable: z.boolean().default(false),
  isGratuity: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

// A charge has to be either a percentage or a flat amount.
const serviceChargeSchema = serviceChargeFields.refine(
  (v) => v.percent != null || v.amountCents != null,
  { message: 'Set either a percentage or a flat amount', path: ['percent'] },
);

settingsRouter.post(
  '/service-charges',
  manager,
  validate({ body: serviceChargeSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.serviceCharge.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

settingsRouter.patch(
  '/service-charges/:id',
  manager,
  validate({ body: serviceChargeFields.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.serviceCharge.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Service charge not found');
    ok(res, await prisma.serviceCharge.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

settingsRouter.delete(
  '/service-charges/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.serviceCharge.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Service charge not found');
    await prisma.serviceCharge.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);
