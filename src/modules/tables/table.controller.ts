import { Router } from 'express';
import { Role, type OrderStatus } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';

export const tableRouter = Router();
tableRouter.use(requireAuth, resolveRestaurant);

const tableStatuses = ['AVAILABLE', 'SEATED', 'DIRTY', 'RESERVED', 'OUT_OF_SERVICE'] as const;

const tableSchema = z.object({
  name: z.string().trim().min(1).max(20),
  sectionId: z.string().nullish(),
  seats: z.number().int().min(1).max(50).default(4),
  posX: z.number().int().min(0).max(5000).default(0),
  posY: z.number().int().min(0).max(5000).default(0),
  shape: z.enum(['square', 'circle', 'rect']).default('square'),
  status: z.enum(tableStatuses).optional(),
});

/** Floor plan with the open check on each seated table. */
tableRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const [sections, tables] = await Promise.all([
      prisma.section.findMany({ where: { restaurantId: req.restaurantId! }, orderBy: { position: 'asc' } }),
      prisma.restaurantTable.findMany({
        where: { restaurantId: req.restaurantId! },
        orderBy: { name: 'asc' },
        include: {
          orders: {
            where: { status: { in: ['OPEN', 'SENT', 'IN_PROGRESS', 'READY'] } },
            orderBy: { openedAt: 'desc' },
            take: 1,
            select: {
              id: true,
              orderNumber: true,
              totalCents: true,
              guestCount: true,
              openedAt: true,
              server: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
    ]);

    ok(res, {
      sections,
      tables: tables.map(({ orders, ...table }) => ({ ...table, openOrder: orders[0] ?? null })),
    });
  }),
);

tableRouter.post(
  '/',
  requireRole(Role.MANAGER),
  validate({ body: tableSchema }),
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.restaurantTable.create({ data: { ...req.body, restaurantId: req.restaurantId! } }),
      201,
    );
  }),
);

tableRouter.patch(
  '/:id',
  validate({ body: tableSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.restaurantTable.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Table not found');
    ok(res, await prisma.restaurantTable.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

tableRouter.delete(
  '/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const exists = await prisma.restaurantTable.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Table not found');
    await prisma.restaurantTable.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Sections ----

tableRouter.post(
  '/sections',
  requireRole(Role.MANAGER),
  validate({ body: z.object({ name: z.string().trim().min(1).max(60), position: z.number().int().min(0).default(0) }) }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.section.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

tableRouter.patch(
  '/sections/:id',
  requireRole(Role.MANAGER),
  validate({ body: z.object({ name: z.string().trim().min(1).max(60).optional(), position: z.number().int().min(0).optional() }) }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.section.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Section not found');
    ok(res, await prisma.section.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

tableRouter.delete(
  '/sections/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    const exists = await prisma.section.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Section not found');
    await prisma.section.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Reservations ----

const reservationSchema = z.object({
  guestName: z.string().trim().min(1).max(120),
  guestPhone: z.string().trim().max(32).nullish(),
  customerId: z.string().nullish(),
  tableId: z.string().nullish(),
  partySize: z.number().int().min(1).max(100).default(2),
  reservedFor: z.coerce.date(),
  notes: z.string().max(500).nullish(),
  status: z.enum(['BOOKED', 'SEATED', 'COMPLETED', 'NO_SHOW', 'CANCELED']).default('BOOKED'),
});

tableRouter.get(
  '/reservations',
  validate({ query: z.object({ date: z.coerce.date().optional() }) }),
  asyncHandler(async (req, res) => {
    const date = (req.query as { date?: Date }).date ?? new Date();
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);

    ok(
      res,
      await prisma.reservation.findMany({
        where: { restaurantId: req.restaurantId!, reservedFor: { gte: start, lt: end } },
        orderBy: { reservedFor: 'asc' },
        include: { table: { select: { id: true, name: true } } },
      }),
    );
  }),
);

tableRouter.post(
  '/reservations',
  validate({ body: reservationSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.reservation.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

tableRouter.patch(
  '/reservations/:id',
  validate({ body: reservationSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.reservation.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Reservation not found');
    ok(res, await prisma.reservation.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

tableRouter.delete(
  '/reservations/:id',
  asyncHandler(async (req, res) => {
    const exists = await prisma.reservation.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Reservation not found');
    await prisma.reservation.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);
