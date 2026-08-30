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

export const deviceRouter = Router();
deviceRouter.use(requireAuth, resolveRestaurant);

const deviceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(['TERMINAL', 'HANDHELD', 'KDS', 'PRINTER', 'KIOSK', 'CARD_READER']).default('TERMINAL'),
  status: z.enum(['ONLINE', 'OFFLINE', 'NEEDS_SETUP']).optional(),
  serialNumber: z.string().max(80).nullish(),
});

deviceRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.device.findMany({
        where: { restaurantId: req.restaurantId! },
        orderBy: [{ type: 'asc' }, { name: 'asc' }],
      }),
    );
  }),
);

deviceRouter.post(
  '/',
  requireRole(Role.MANAGER),
  validate({ body: deviceSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.device.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

deviceRouter.patch(
  '/:id',
  requireRole(Role.MANAGER),
  validate({ body: deviceSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.device.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Device not found');
    ok(res, await prisma.device.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

/** Devices call this to report they are alive. */
deviceRouter.post(
  '/:id/heartbeat',
  asyncHandler(async (req, res) => {
    const exists = await prisma.device.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Device not found');
    ok(
      res,
      await prisma.device.update({
        where: { id: req.params.id },
        data: { status: 'ONLINE', lastSeenAt: new Date() },
      }),
    );
  }),
);

deviceRouter.delete(
  '/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const exists = await prisma.device.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Device not found');
    await prisma.device.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);
