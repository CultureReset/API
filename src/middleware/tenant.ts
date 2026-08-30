import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../lib/errors';
import { prisma } from '../lib/prisma';

/**
 * Resolves the restaurant the caller is acting on, from (in order):
 *   1. the `:restaurantId` route param
 *   2. the `X-Restaurant-Id` header
 *   3. the caller's only membership, when they have exactly one
 *
 * Also verifies membership, so every downstream query is tenant-safe.
 */
export async function resolveRestaurant(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.user) throw ApiError.unauthorized();

    const explicit =
      (req.params.restaurantId as string | undefined) ||
      (req.header('x-restaurant-id') ?? undefined) ||
      (typeof req.query.restaurantId === 'string' ? req.query.restaurantId : undefined);

    const memberships = await prisma.membership.findMany({
      where: { userId: req.user.id },
      select: { restaurantId: true, role: true },
    });

    if (memberships.length === 0) {
      throw ApiError.forbidden('Your account is not assigned to any location yet');
    }

    const membership = explicit
      ? memberships.find((m) => m.restaurantId === explicit)
      : memberships[0];

    if (!membership) {
      throw ApiError.forbidden('You do not have access to that location');
    }

    req.restaurantId = membership.restaurantId;
    req.role = membership.role;
    next();
  } catch (error) {
    next(error);
  }
}
