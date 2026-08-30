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

export const laborRouter = Router();
laborRouter.use(requireAuth, resolveRestaurant);

const entryInclude = {
  user: { select: { id: true, firstName: true, lastName: true, avatarUrl: true, jobTitle: true } },
};

function hoursBetween(start: Date, end: Date, breakMinutes: number) {
  const minutes = Math.max(0, (end.getTime() - start.getTime()) / 60000 - breakMinutes);
  return Math.round((minutes / 60) * 100) / 100;
}

/** Time entries for a date range, defaulting to today. */
laborRouter.get(
  '/time-entries',
  validate({
    query: z.object({
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
      userId: z.string().optional(),
      openOnly: z.coerce.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const q = req.query as { from?: Date; to?: Date; userId?: string; openOnly?: boolean };
    const from = q.from ?? new Date(new Date().setHours(0, 0, 0, 0));
    const to = q.to ?? new Date(new Date().setHours(23, 59, 59, 999));

    const entries = await prisma.timeEntry.findMany({
      where: {
        restaurantId: req.restaurantId!,
        ...(q.userId ? { userId: q.userId } : {}),
        ...(q.openOnly ? { clockOutAt: null } : { clockInAt: { gte: from, lte: to } }),
      },
      orderBy: { clockInAt: 'desc' },
      include: entryInclude,
    });

    const enriched = entries.map((entry) => {
      const end = entry.clockOutAt ?? new Date();
      const hours = hoursBetween(entry.clockInAt, end, entry.breakMinutes);
      return {
        ...entry,
        hours,
        laborCostCents: Math.round(hours * (entry.hourlyRateCents ?? 0)),
      };
    });

    ok(res, {
      entries: enriched,
      totals: {
        hours: Math.round(enriched.reduce((s, e) => s + e.hours, 0) * 100) / 100,
        laborCostCents: enriched.reduce((s, e) => s + e.laborCostCents, 0),
        onShift: enriched.filter((e) => !e.clockOutAt).length,
      },
    });
  }),
);

laborRouter.post(
  '/clock-in',
  validate({ body: z.object({ userId: z.string().optional(), jobTitle: z.string().max(80).optional() }) }),
  asyncHandler(async (req, res) => {
    const userId = req.body.userId ?? req.user!.id;

    if (userId !== req.user!.id && !['OWNER', 'ADMIN', 'MANAGER'].includes(req.role ?? '')) {
      throw ApiError.forbidden('Only managers can clock in other staff');
    }

    const membership = await prisma.membership.findFirst({
      where: { userId, restaurantId: req.restaurantId! },
      include: { user: { select: { hourlyRateCents: true, jobTitle: true } } },
    });
    if (!membership) throw ApiError.notFound('That person is not on this location’s team');

    const open = await prisma.timeEntry.findFirst({
      where: { userId, restaurantId: req.restaurantId!, clockOutAt: null },
    });
    if (open) throw ApiError.conflict('That person is already clocked in');

    const entry = await prisma.timeEntry.create({
      data: {
        restaurantId: req.restaurantId!,
        userId,
        status: 'CLOCKED_IN',
        jobTitle: req.body.jobTitle ?? membership.user.jobTitle ?? membership.role,
        hourlyRateCents: membership.user.hourlyRateCents,
      },
      include: entryInclude,
    });

    ok(res, entry, 201);
  }),
);

laborRouter.post(
  '/clock-out',
  validate({
    body: z.object({
      entryId: z.string().optional(),
      breakMinutes: z.number().int().min(0).max(1440).optional(),
      declaredTipsCents: z.number().int().min(0).max(10_000_000).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const entry = req.body.entryId
      ? await prisma.timeEntry.findFirst({
          where: { id: req.body.entryId, restaurantId: req.restaurantId! },
        })
      : await prisma.timeEntry.findFirst({
          where: { userId: req.user!.id, restaurantId: req.restaurantId!, clockOutAt: null },
        });

    if (!entry) throw ApiError.notFound('No open shift found');
    if (entry.clockOutAt) throw ApiError.conflict('That shift is already closed');
    if (entry.userId !== req.user!.id && !['OWNER', 'ADMIN', 'MANAGER'].includes(req.role ?? '')) {
      throw ApiError.forbidden('Only managers can clock out other staff');
    }

    ok(
      res,
      await prisma.timeEntry.update({
        where: { id: entry.id },
        data: {
          clockOutAt: new Date(),
          status: 'CLOCKED_OUT',
          breakMinutes: req.body.breakMinutes ?? entry.breakMinutes,
          declaredTipsCents: req.body.declaredTipsCents ?? entry.declaredTipsCents,
        },
        include: entryInclude,
      }),
    );
  }),
);

laborRouter.patch(
  '/time-entries/:id',
  requireRole(Role.MANAGER),
  validate({
    body: z.object({
      clockInAt: z.coerce.date().optional(),
      clockOutAt: z.coerce.date().nullish(),
      breakMinutes: z.number().int().min(0).max(1440).optional(),
      declaredTipsCents: z.number().int().min(0).optional(),
      hourlyRateCents: z.number().int().min(0).nullish(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const entry = await prisma.timeEntry.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!entry) throw ApiError.notFound('Time entry not found');

    const clockIn = req.body.clockInAt ?? entry.clockInAt;
    const clockOut = req.body.clockOutAt ?? entry.clockOutAt;
    if (clockOut && clockOut <= clockIn) {
      throw ApiError.badRequest('Clock-out has to be after clock-in');
    }

    ok(
      res,
      await prisma.timeEntry.update({
        where: { id: entry.id },
        data: { ...req.body, ...(clockOut ? { status: 'CLOCKED_OUT' } : {}) },
        include: entryInclude,
      }),
    );
  }),
);

laborRouter.delete(
  '/time-entries/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const entry = await prisma.timeEntry.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!entry) throw ApiError.notFound('Time entry not found');
    await prisma.timeEntry.delete({ where: { id: entry.id } });
    ok(res, { success: true });
  }),
);
