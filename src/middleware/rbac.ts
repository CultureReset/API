import type { NextFunction, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { ApiError } from '../lib/errors';

/**
 * Roles ordered from most to least privileged. A role satisfies a requirement
 * when its rank is less than or equal to the required role's rank, except for
 * the station roles (SERVER/BARTENDER/KITCHEN/CASHIER) which are siblings and
 * must be listed explicitly.
 */
const RANK: Record<Role, number> = {
  OWNER: 0,
  ADMIN: 1,
  MANAGER: 2,
  SERVER: 3,
  BARTENDER: 3,
  CASHIER: 3,
  KITCHEN: 4,
  READ_ONLY: 5,
};

/** Requires the caller's role to be at least as privileged as `minimum`. */
export function requireRole(minimum: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.role) return next(ApiError.forbidden());
    if (RANK[req.role] <= RANK[minimum]) return next();
    return next(ApiError.forbidden(`This action requires ${minimum.toLowerCase()} access or higher`));
  };
}

/** Requires the caller's role to be one of `roles`. */
export function requireAnyRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.role && roles.includes(req.role)) return next();
    return next(ApiError.forbidden('You do not have permission to do that'));
  };
}

/** Blocks write verbs for read-only members. */
export function blockReadOnlyWrites(req: Request, _res: Response, next: NextFunction) {
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (isWrite && req.role === Role.READ_ONLY) {
    return next(ApiError.forbidden('Your account has read-only access'));
  }
  next();
}

export const MANAGER_UP: Role[] = [Role.OWNER, Role.ADMIN, Role.MANAGER];
