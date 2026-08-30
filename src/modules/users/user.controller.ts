import { Router } from 'express';
import { Role } from '@prisma/client';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok, pageMeta, paginated, parsePagination } from '../../lib/http';
import { hashPassword } from '../../lib/password';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { requireRole } from '../../middleware/rbac';
import { resolveRestaurant } from '../../middleware/tenant';
import { validate } from '../../middleware/validate';
import { passwordSchema } from '../auth/auth.schema';

export const userRouter = Router();

userRouter.use(requireAuth, resolveRestaurant);

const roles = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'SERVER',
  'BARTENDER',
  'KITCHEN',
  'CASHIER',
  'READ_ONLY',
] as const;

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(120).optional(),
  role: z.enum(roles).optional(),
  status: z.enum(['active', 'inactive', 'all']).default('all'),
});

const createSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().toLowerCase().email(),
  password: passwordSchema,
  role: z.enum(roles).default('SERVER'),
  phone: z.string().trim().max(32).nullish(),
  jobTitle: z.string().trim().max(80).nullish(),
  hourlyRateCents: z.number().int().min(0).max(1_000_000).nullish(),
  pin: z.string().regex(/^\d{4,6}$/).nullish(),
});

const updateSchema = createSchema.partial().omit({ password: true }).extend({
  isActive: z.boolean().optional(),
});

const memberSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  jobTitle: true,
  hourlyRateCents: true,
  avatarUrl: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

/** Staff at the current location. */
userRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => {
    const { page, perPage, skip, take } = parsePagination(req.query);
    const { search, role, status } = req.query as unknown as z.infer<typeof listQuery>;

    const where = {
      restaurantId: req.restaurantId!,
      ...(role ? { role: role as Role } : {}),
      user: {
        ...(status === 'all' ? {} : { isActive: status === 'active' }),
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: 'insensitive' as const } },
                { lastName: { contains: search, mode: 'insensitive' as const } },
                { email: { contains: search, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
    };

    const [rows, total] = await Promise.all([
      prisma.membership.findMany({
        where,
        skip,
        take,
        orderBy: { user: { firstName: 'asc' } },
        select: { role: true, createdAt: true, user: { select: memberSelect } },
      }),
      prisma.membership.count({ where }),
    ]);

    paginated(
      res,
      rows.map((r) => ({ ...r.user, role: r.role, joinedAt: r.createdAt })),
      pageMeta(page, perPage, total),
    );
  }),
);

userRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const membership = await prisma.membership.findFirst({
      where: { restaurantId: req.restaurantId!, userId: req.params.id },
      select: { role: true, createdAt: true, user: { select: memberSelect } },
    });
    if (!membership) throw ApiError.notFound('Team member not found');
    ok(res, { ...membership.user, role: membership.role, joinedAt: membership.createdAt });
  }),
);

/** Adds a team member — creating the user account when the email is new. */
userRouter.post(
  '/',
  requireRole(Role.MANAGER),
  validate({ body: createSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createSchema>;

    if (body.role === 'OWNER' && req.role !== Role.OWNER) {
      throw ApiError.forbidden('Only an owner can grant owner access');
    }

    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing && existing.organizationId !== req.user!.organizationId) {
      throw ApiError.conflict('That email is already registered to another business');
    }

    const member = await prisma.$transaction(async (tx) => {
      const user =
        existing ??
        (await tx.user.create({
          data: {
            organizationId: req.user!.organizationId,
            email: body.email,
            passwordHash: await hashPassword(body.password),
            firstName: body.firstName,
            lastName: body.lastName,
            phone: body.phone ?? undefined,
            jobTitle: body.jobTitle ?? undefined,
            hourlyRateCents: body.hourlyRateCents ?? undefined,
            pin: body.pin ? await hashPassword(body.pin) : undefined,
            emailVerifiedAt: new Date(),
          },
        }));

      const already = await tx.membership.findUnique({
        where: { userId_restaurantId: { userId: user.id, restaurantId: req.restaurantId! } },
      });
      if (already) throw ApiError.conflict('That person is already on this location’s team');

      await tx.membership.create({
        data: { userId: user.id, restaurantId: req.restaurantId!, role: body.role as Role },
      });

      return user;
    });

    const created = await prisma.user.findUnique({ where: { id: member.id }, select: memberSelect });
    ok(res, { ...created, role: body.role }, 201);
  }),
);

userRouter.patch(
  '/:id',
  requireRole(Role.MANAGER),
  validate({ body: updateSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof updateSchema>;

    const membership = await prisma.membership.findFirst({
      where: { restaurantId: req.restaurantId!, userId: req.params.id },
    });
    if (!membership) throw ApiError.notFound('Team member not found');

    if (body.role && body.role === 'OWNER' && req.role !== Role.OWNER) {
      throw ApiError.forbidden('Only an owner can grant owner access');
    }
    if (membership.role === Role.OWNER && req.role !== Role.OWNER) {
      throw ApiError.forbidden('Only an owner can edit another owner');
    }

    const { role, pin, ...userFields } = body;

    await prisma.$transaction(async (tx) => {
      if (Object.keys(userFields).length > 0 || pin !== undefined) {
        await tx.user.update({
          where: { id: req.params.id },
          data: {
            ...userFields,
            ...(pin !== undefined ? { pin: pin ? await hashPassword(pin) : null } : {}),
          },
        });
      }
      if (role) {
        await tx.membership.update({ where: { id: membership.id }, data: { role: role as Role } });
      }
    });

    const updated = await prisma.user.findUnique({ where: { id: req.params.id }, select: memberSelect });
    ok(res, { ...updated, role: role ?? membership.role });
  }),
);

/** Removes the member from this location; the user account itself is kept. */
userRouter.delete(
  '/:id',
  requireRole(Role.MANAGER),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.user!.id) {
      throw ApiError.badRequest('You cannot remove yourself from a location');
    }
    const membership = await prisma.membership.findFirst({
      where: { restaurantId: req.restaurantId!, userId: req.params.id },
    });
    if (!membership) throw ApiError.notFound('Team member not found');
    if (membership.role === Role.OWNER && req.role !== Role.OWNER) {
      throw ApiError.forbidden('Only an owner can remove another owner');
    }

    await prisma.membership.delete({ where: { id: membership.id } });
    ok(res, { success: true });
  }),
);
