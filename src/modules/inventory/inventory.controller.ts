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

export const inventoryRouter = Router();
inventoryRouter.use(requireAuth, resolveRestaurant);

const manager = requireRole(Role.MANAGER);

const itemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  sku: z.string().max(60).nullish(),
  vendorId: z.string().nullish(),
  unit: z.string().max(20).default('each'),
  quantityOnHand: z.number().min(0).max(1_000_000).default(0),
  parLevel: z.number().min(0).max(1_000_000).default(0),
  reorderPoint: z.number().min(0).max(1_000_000).default(0),
  unitCostCents: z.number().int().min(0).max(10_000_000).default(0),
});

inventoryRouter.get(
  '/items',
  validate({
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),
      perPage: z.coerce.number().int().min(1).max(200).default(50),
      search: z.string().trim().max(120).optional(),
      lowOnly: z.coerce.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const q = req.query as { search?: string; lowOnly?: boolean };
    const { page, perPage, skip, take } = parsePagination(req.query);

    const where = {
      restaurantId: req.restaurantId!,
      ...(q.search ? { name: { contains: q.search, mode: 'insensitive' as const } } : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.inventoryItem.findMany({
        where,
        skip,
        take,
        orderBy: { name: 'asc' },
        include: { vendor: { select: { id: true, name: true } } },
      }),
      prisma.inventoryItem.count({ where }),
    ]);

    // `lowOnly` is applied after the query because the comparison is between
    // two columns, which Prisma cannot express in a plain where clause.
    const items = q.lowOnly ? rows.filter((i) => i.quantityOnHand <= i.reorderPoint) : rows;
    paginated(res, items, pageMeta(page, perPage, q.lowOnly ? items.length : total));
  }),
);

inventoryRouter.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const items = await prisma.inventoryItem.findMany({ where: { restaurantId: req.restaurantId! } });
    const low = items.filter((i) => i.quantityOnHand <= i.reorderPoint);
    ok(res, {
      itemCount: items.length,
      lowStockCount: low.length,
      outOfStockCount: items.filter((i) => i.quantityOnHand <= 0).length,
      inventoryValueCents: Math.round(
        items.reduce((sum, i) => sum + i.quantityOnHand * i.unitCostCents, 0),
      ),
      lowStock: low.slice(0, 10),
    });
  }),
);

inventoryRouter.post(
  '/items',
  manager,
  validate({ body: itemSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.inventoryItem.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

inventoryRouter.patch(
  '/items/:id',
  manager,
  validate({ body: itemSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.inventoryItem.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Inventory item not found');
    ok(res, await prisma.inventoryItem.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

/** Records a physical count, replacing or adjusting on-hand quantity. */
inventoryRouter.post(
  '/items/:id/count',
  validate({
    body: z.object({
      quantityOnHand: z.number().min(0).max(1_000_000).optional(),
      adjustBy: z.number().min(-1_000_000).max(1_000_000).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const item = await prisma.inventoryItem.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!item) throw ApiError.notFound('Inventory item not found');

    const { quantityOnHand, adjustBy } = req.body as { quantityOnHand?: number; adjustBy?: number };
    if (quantityOnHand === undefined && adjustBy === undefined) {
      throw ApiError.badRequest('Provide either a new count or an adjustment');
    }

    const next =
      quantityOnHand !== undefined
        ? quantityOnHand
        : Math.max(0, item.quantityOnHand + (adjustBy ?? 0));

    ok(res, await prisma.inventoryItem.update({ where: { id: item.id }, data: { quantityOnHand: next } }));
  }),
);

inventoryRouter.delete(
  '/items/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.inventoryItem.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Inventory item not found');
    await prisma.inventoryItem.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Vendors ----

const vendorSchema = z.object({
  name: z.string().trim().min(1).max(120),
  contactName: z.string().max(120).nullish(),
  email: z.string().email().nullish(),
  phone: z.string().max(32).nullish(),
});

inventoryRouter.get(
  '/vendors',
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.vendor.findMany({
        where: { restaurantId: req.restaurantId! },
        orderBy: { name: 'asc' },
        include: { _count: { select: { inventoryItems: true, purchaseOrders: true } } },
      }),
    );
  }),
);

inventoryRouter.post(
  '/vendors',
  manager,
  validate({ body: vendorSchema }),
  asyncHandler(async (req, res) => {
    ok(res, await prisma.vendor.create({ data: { ...req.body, restaurantId: req.restaurantId! } }), 201);
  }),
);

inventoryRouter.patch(
  '/vendors/:id',
  manager,
  validate({ body: vendorSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.vendor.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Vendor not found');
    ok(res, await prisma.vendor.update({ where: { id: req.params.id }, data: req.body }));
  }),
);

inventoryRouter.delete(
  '/vendors/:id',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.vendor.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Vendor not found');
    await prisma.vendor.delete({ where: { id: req.params.id } });
    ok(res, { success: true });
  }),
);

// ---- Purchase orders ----

const poSchema = z.object({
  vendorId: z.string().nullish(),
  expectedAt: z.coerce.date().nullish(),
  status: z
    .enum(['DRAFT', 'SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELED'])
    .default('DRAFT'),
  lines: z
    .array(
      z.object({
        inventoryItemId: z.string().nullish(),
        name: z.string().trim().min(1).max(120),
        quantity: z.number().min(0).max(1_000_000).default(1),
        unitCostCents: z.number().int().min(0).max(10_000_000).default(0),
      }),
    )
    .max(200)
    .default([]),
});

inventoryRouter.get(
  '/purchase-orders',
  asyncHandler(async (req, res) => {
    ok(
      res,
      await prisma.purchaseOrder.findMany({
        where: { restaurantId: req.restaurantId! },
        orderBy: { createdAt: 'desc' },
        include: { vendor: { select: { id: true, name: true } }, lines: true },
      }),
    );
  }),
);

inventoryRouter.post(
  '/purchase-orders',
  manager,
  validate({ body: poSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof poSchema>;
    const totalCents = body.lines.reduce((s, l) => s + Math.round(l.quantity * l.unitCostCents), 0);
    const count = await prisma.purchaseOrder.count({ where: { restaurantId: req.restaurantId! } });

    ok(
      res,
      await prisma.purchaseOrder.create({
        data: {
          restaurantId: req.restaurantId!,
          vendorId: body.vendorId ?? undefined,
          expectedAt: body.expectedAt ?? undefined,
          status: body.status,
          number: `PO-${String(count + 1).padStart(4, '0')}`,
          totalCents,
          lines: { create: body.lines },
        },
        include: { lines: true, vendor: true },
      }),
      201,
    );
  }),
);

/** Receives a purchase order and rolls the quantities into on-hand stock. */
inventoryRouter.post(
  '/purchase-orders/:id/receive',
  manager,
  asyncHandler(async (req, res) => {
    const po = await prisma.purchaseOrder.findFirst({
      where: { id: req.params.id, restaurantId: req.restaurantId! },
      include: { lines: true },
    });
    if (!po) throw ApiError.notFound('Purchase order not found');
    if (po.status === 'RECEIVED') throw ApiError.conflict('This order was already received');

    await prisma.$transaction(async (tx) => {
      for (const line of po.lines) {
        if (!line.inventoryItemId) continue;
        await tx.inventoryItem.update({
          where: { id: line.inventoryItemId },
          data: {
            quantityOnHand: { increment: line.quantity },
            unitCostCents: line.unitCostCents || undefined,
          },
        });
        await tx.purchaseOrderLine.update({
          where: { id: line.id },
          data: { receivedQty: line.quantity },
        });
      }
      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { status: 'RECEIVED', receivedAt: new Date() },
      });
    });

    ok(
      res,
      await prisma.purchaseOrder.findUnique({ where: { id: po.id }, include: { lines: true, vendor: true } }),
    );
  }),
);
