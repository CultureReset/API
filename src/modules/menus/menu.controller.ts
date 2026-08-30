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

export const menuRouter = Router();
menuRouter.use(requireAuth, resolveRestaurant);

const manager = requireRole(Role.MANAGER);
const itemStatus = ['AVAILABLE', 'OUT_OF_STOCK', 'HIDDEN'] as const;

/** Confirms a menu belongs to the caller's location before mutating it. */
async function assertMenu(restaurantId: string, menuId: string) {
  const menu = await prisma.menu.findFirst({ where: { id: menuId, restaurantId } });
  if (!menu) throw ApiError.notFound('Menu not found');
  return menu;
}

async function assertGroup(restaurantId: string, groupId: string) {
  const group = await prisma.menuGroup.findFirst({
    where: { id: groupId, menu: { restaurantId } },
  });
  if (!group) throw ApiError.notFound('Menu group not found');
  return group;
}

async function assertItem(restaurantId: string, itemId: string) {
  const item = await prisma.menuItem.findFirst({
    where: { id: itemId, menuGroup: { menu: { restaurantId } } },
  });
  if (!item) throw ApiError.notFound('Menu item not found');
  return item;
}

// --------------------------------------------------------------------------
// Menus
// --------------------------------------------------------------------------

const menuSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).nullish(),
  position: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
  availableFrom: z.string().regex(/^\d{2}:\d{2}$/).nullish(),
  availableTo: z.string().regex(/^\d{2}:\d{2}$/).nullish(),
});

menuRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const menus = await prisma.menu.findMany({
      where: { restaurantId: req.restaurantId! },
      orderBy: { position: 'asc' },
      include: {
        groups: {
          orderBy: { position: 'asc' },
          include: {
            items: {
              orderBy: { position: 'asc' },
              include: {
                modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } },
              },
            },
          },
        },
      },
    });
    ok(res, menus);
  }),
);

menuRouter.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const menus = await prisma.menu.findMany({
      where: { restaurantId: req.restaurantId! },
      orderBy: { position: 'asc' },
      include: { _count: { select: { groups: true } } },
    });
    const itemCount = await prisma.menuItem.count({
      where: { menuGroup: { menu: { restaurantId: req.restaurantId! } } },
    });
    ok(res, { menus, itemCount });
  }),
);

menuRouter.post(
  '/',
  manager,
  validate({ body: menuSchema }),
  asyncHandler(async (req, res) => {
    const menu = await prisma.menu.create({ data: { ...req.body, restaurantId: req.restaurantId! } });
    ok(res, menu, 201);
  }),
);

menuRouter.get(
  '/:menuId',
  asyncHandler(async (req, res) => {
    await assertMenu(req.restaurantId!, req.params.menuId);
    const menu = await prisma.menu.findUnique({
      where: { id: req.params.menuId },
      include: {
        groups: {
          orderBy: { position: 'asc' },
          include: {
            items: {
              orderBy: { position: 'asc' },
              include: { modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } } },
            },
          },
        },
      },
    });
    ok(res, menu);
  }),
);

menuRouter.patch(
  '/:menuId',
  manager,
  validate({ body: menuSchema.partial() }),
  asyncHandler(async (req, res) => {
    await assertMenu(req.restaurantId!, req.params.menuId);
    ok(res, await prisma.menu.update({ where: { id: req.params.menuId }, data: req.body }));
  }),
);

menuRouter.delete(
  '/:menuId',
  manager,
  asyncHandler(async (req, res) => {
    await assertMenu(req.restaurantId!, req.params.menuId);
    await prisma.menu.delete({ where: { id: req.params.menuId } });
    ok(res, { success: true });
  }),
);

// --------------------------------------------------------------------------
// Groups
// --------------------------------------------------------------------------

const groupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).nullish(),
  position: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

menuRouter.post(
  '/:menuId/groups',
  manager,
  validate({ body: groupSchema }),
  asyncHandler(async (req, res) => {
    await assertMenu(req.restaurantId!, req.params.menuId);
    const group = await prisma.menuGroup.create({ data: { ...req.body, menuId: req.params.menuId } });
    ok(res, group, 201);
  }),
);

menuRouter.patch(
  '/groups/:groupId',
  manager,
  validate({ body: groupSchema.partial() }),
  asyncHandler(async (req, res) => {
    await assertGroup(req.restaurantId!, req.params.groupId);
    ok(res, await prisma.menuGroup.update({ where: { id: req.params.groupId }, data: req.body }));
  }),
);

menuRouter.delete(
  '/groups/:groupId',
  manager,
  asyncHandler(async (req, res) => {
    await assertGroup(req.restaurantId!, req.params.groupId);
    await prisma.menuGroup.delete({ where: { id: req.params.groupId } });
    ok(res, { success: true });
  }),
);

menuRouter.put(
  '/groups/reorder',
  manager,
  validate({ body: z.object({ ids: z.array(z.string()).max(200) }) }),
  asyncHandler(async (req, res) => {
    const ids = req.body.ids as string[];
    await Promise.all(
      ids.map(async (id, position) => {
        await assertGroup(req.restaurantId!, id);
        return prisma.menuGroup.update({ where: { id }, data: { position } });
      }),
    );
    ok(res, { success: true });
  }),
);

// --------------------------------------------------------------------------
// Items
// --------------------------------------------------------------------------

const itemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).nullish(),
  sku: z.string().max(60).nullish(),
  plu: z.string().max(20).nullish(),
  priceCents: z.number().int().min(0).max(10_000_000),
  costCents: z.number().int().min(0).max(10_000_000).nullish(),
  imageUrl: z.string().url().nullish(),
  calories: z.number().int().min(0).max(20000).nullish(),
  position: z.number().int().min(0).default(0),
  status: z.enum(itemStatus).default('AVAILABLE'),
  isTaxable: z.boolean().default(true),
  taxRateId: z.string().nullish(),
  prepMinutes: z.number().int().min(0).max(600).nullish(),
  allergens: z.array(z.string().max(40)).max(20).default([]),
  tags: z.array(z.string().max(40)).max(20).default([]),
  popular: z.boolean().default(false),
  modifierGroupIds: z.array(z.string()).max(30).optional(),
});

menuRouter.get(
  '/items/all',
  asyncHandler(async (req, res) => {
    const items = await prisma.menuItem.findMany({
      where: { menuGroup: { menu: { restaurantId: req.restaurantId! } } },
      orderBy: [{ menuGroup: { position: 'asc' } }, { position: 'asc' }],
      include: { menuGroup: { select: { id: true, name: true, menu: { select: { id: true, name: true } } } } },
    });
    ok(res, items);
  }),
);

menuRouter.post(
  '/groups/:groupId/items',
  manager,
  validate({ body: itemSchema }),
  asyncHandler(async (req, res) => {
    await assertGroup(req.restaurantId!, req.params.groupId);
    const { modifierGroupIds, ...data } = req.body as z.infer<typeof itemSchema>;

    const item = await prisma.menuItem.create({
      data: {
        ...data,
        menuGroupId: req.params.groupId,
        ...(modifierGroupIds?.length
          ? {
              modifierGroups: {
                create: modifierGroupIds.map((modifierGroupId, position) => ({ modifierGroupId, position })),
              },
            }
          : {}),
      },
      include: { modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } } },
    });
    ok(res, item, 201);
  }),
);

menuRouter.get(
  '/items/:itemId',
  asyncHandler(async (req, res) => {
    await assertItem(req.restaurantId!, req.params.itemId);
    const item = await prisma.menuItem.findUnique({
      where: { id: req.params.itemId },
      include: {
        modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } },
        menuGroup: { select: { id: true, name: true, menuId: true } },
      },
    });
    ok(res, item);
  }),
);

menuRouter.patch(
  '/items/:itemId',
  manager,
  validate({ body: itemSchema.partial() }),
  asyncHandler(async (req, res) => {
    await assertItem(req.restaurantId!, req.params.itemId);
    const { modifierGroupIds, ...data } = req.body as Partial<z.infer<typeof itemSchema>>;

    const item = await prisma.$transaction(async (tx) => {
      if (modifierGroupIds) {
        await tx.menuItemModifierGroup.deleteMany({ where: { menuItemId: req.params.itemId } });
        if (modifierGroupIds.length) {
          await tx.menuItemModifierGroup.createMany({
            data: modifierGroupIds.map((modifierGroupId, position) => ({
              menuItemId: req.params.itemId,
              modifierGroupId,
              position,
            })),
          });
        }
      }
      return tx.menuItem.update({
        where: { id: req.params.itemId },
        data,
        include: { modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } } },
      });
    });

    ok(res, item);
  }),
);

/** 86 / un-86 an item from the floor without opening the full editor. */
menuRouter.post(
  '/items/:itemId/availability',
  requireRole(Role.SERVER),
  validate({ body: z.object({ status: z.enum(itemStatus) }) }),
  asyncHandler(async (req, res) => {
    await assertItem(req.restaurantId!, req.params.itemId);
    ok(
      res,
      await prisma.menuItem.update({
        where: { id: req.params.itemId },
        data: { status: req.body.status },
      }),
    );
  }),
);

menuRouter.delete(
  '/items/:itemId',
  manager,
  asyncHandler(async (req, res) => {
    await assertItem(req.restaurantId!, req.params.itemId);
    await prisma.menuItem.delete({ where: { id: req.params.itemId } });
    ok(res, { success: true });
  }),
);

menuRouter.put(
  '/items/reorder',
  manager,
  validate({ body: z.object({ ids: z.array(z.string()).max(500) }) }),
  asyncHandler(async (req, res) => {
    const ids = req.body.ids as string[];
    await Promise.all(
      ids.map(async (id, position) => {
        await assertItem(req.restaurantId!, id);
        return prisma.menuItem.update({ where: { id }, data: { position } });
      }),
    );
    ok(res, { success: true });
  }),
);

// --------------------------------------------------------------------------
// Modifier groups
// --------------------------------------------------------------------------

const modifierGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  minSelections: z.number().int().min(0).max(50).default(0),
  maxSelections: z.number().int().min(0).max(50).default(1),
  isRequired: z.boolean().default(false),
  position: z.number().int().min(0).default(0),
  modifiers: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(80),
        priceCents: z.number().int().min(0).max(1_000_000).default(0),
        isDefault: z.boolean().default(false),
        status: z.enum(itemStatus).default('AVAILABLE'),
      }),
    )
    .max(100)
    .optional(),
});

menuRouter.get(
  '/modifier-groups/all',
  asyncHandler(async (req, res) => {
    const groups = await prisma.modifierGroup.findMany({
      where: { restaurantId: req.restaurantId! },
      orderBy: { position: 'asc' },
      include: { modifiers: { orderBy: { position: 'asc' } }, _count: { select: { menuItems: true } } },
    });
    ok(res, groups);
  }),
);

menuRouter.post(
  '/modifier-groups',
  manager,
  validate({ body: modifierGroupSchema }),
  asyncHandler(async (req, res) => {
    const { modifiers, ...data } = req.body as z.infer<typeof modifierGroupSchema>;
    const group = await prisma.modifierGroup.create({
      data: {
        ...data,
        restaurantId: req.restaurantId!,
        modifiers: {
          create: (modifiers ?? []).map((m, position) => ({
            name: m.name,
            priceCents: m.priceCents,
            isDefault: m.isDefault,
            status: m.status,
            position,
          })),
        },
      },
      include: { modifiers: true },
    });
    ok(res, group, 201);
  }),
);

menuRouter.patch(
  '/modifier-groups/:groupId',
  manager,
  validate({ body: modifierGroupSchema.partial() }),
  asyncHandler(async (req, res) => {
    const exists = await prisma.modifierGroup.findFirst({
      where: { id: req.params.groupId, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Modifier group not found');

    const { modifiers, ...data } = req.body as Partial<z.infer<typeof modifierGroupSchema>>;

    const group = await prisma.$transaction(async (tx) => {
      if (modifiers) {
        // Replace the full set; order comes from the array position.
        await tx.modifier.deleteMany({ where: { modifierGroupId: req.params.groupId } });
        await tx.modifier.createMany({
          data: modifiers.map((m, position) => ({
            modifierGroupId: req.params.groupId,
            name: m.name,
            priceCents: m.priceCents,
            isDefault: m.isDefault,
            status: m.status,
            position,
          })),
        });
      }
      return tx.modifierGroup.update({
        where: { id: req.params.groupId },
        data,
        include: { modifiers: { orderBy: { position: 'asc' } } },
      });
    });

    ok(res, group);
  }),
);

menuRouter.delete(
  '/modifier-groups/:groupId',
  manager,
  asyncHandler(async (req, res) => {
    const exists = await prisma.modifierGroup.findFirst({
      where: { id: req.params.groupId, restaurantId: req.restaurantId! },
    });
    if (!exists) throw ApiError.notFound('Modifier group not found');
    await prisma.modifierGroup.delete({ where: { id: req.params.groupId } });
    ok(res, { success: true });
  }),
);
