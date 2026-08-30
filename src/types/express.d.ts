import type { Role } from '@prisma/client';

declare global {
  namespace Express {
    interface AuthUser {
      id: string;
      email: string;
      organizationId: string;
      firstName: string;
      lastName: string;
    }
    interface Request {
      user?: AuthUser;
      /** Restaurant resolved from the X-Restaurant-Id header or :restaurantId param. */
      restaurantId?: string;
      /** The caller's role at `restaurantId`. */
      role?: Role;
    }
  }
}

export {};
