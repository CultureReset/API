import { Role, type ServiceModel } from '@prisma/client';
import { env } from '../../config/env';
import { ApiError } from '../../lib/errors';
import {
  hashToken,
  randomToken,
  signAccessToken,
  signRefreshToken,
  ttlToMs,
  verifyRefreshToken,
} from '../../lib/jwt';
import { hashPassword, verifyPassword } from '../../lib/password';
import { prisma } from '../../lib/prisma';
import { seedStarterRestaurant } from '../restaurants/restaurant.defaults';
import type { RegisterInput } from './auth.schema';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'location';
}

async function uniqueSlug(base: string, exists: (slug: string) => Promise<boolean>) {
  let slug = slugify(base);
  let suffix = 1;
  while (await exists(slug)) {
    suffix += 1;
    slug = `${slugify(base)}-${suffix}`;
  }
  return slug;
}

export interface SessionContext {
  userAgent?: string;
  ip?: string;
}

async function issueSession(
  user: { id: string; email: string; organizationId: string },
  context: SessionContext = {},
) {
  const jti = randomToken(16);
  const accessToken = signAccessToken({
    sub: user.id,
    organizationId: user.organizationId,
    email: user.email,
  });
  const refreshToken = signRefreshToken({ sub: user.id, jti });

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      userAgent: context.userAgent?.slice(0, 255),
      ip: context.ip,
      expiresAt: new Date(Date.now() + ttlToMs(env.jwt.refreshTtl)),
    },
  });

  return { accessToken, refreshToken, expiresIn: ttlToMs(env.jwt.accessTtl) / 1000 };
}

export const publicUserSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  avatarUrl: true,
  jobTitle: true,
  isActive: true,
  organizationId: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

export async function loadSessionUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...publicUserSelect,
      organization: { select: { id: true, name: true, slug: true, currency: true, timezone: true } },
      memberships: {
        select: {
          role: true,
          restaurant: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              serviceModel: true,
              city: true,
              state: true,
              timezone: true,
              currency: true,
              logoUrl: true,
            },
          },
        },
      },
    },
  });
  if (!user) throw ApiError.notFound('User not found');

  const { memberships, ...rest } = user;
  return {
    ...rest,
    restaurants: memberships.map((m) => ({ ...m.restaurant, role: m.role })),
  };
}

export async function register(input: RegisterInput, context: SessionContext = {}) {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) throw ApiError.conflict('An account with that email already exists');

  const orgSlug = await uniqueSlug(input.organizationName, async (slug) =>
    Boolean(await prisma.organization.findUnique({ where: { slug } })),
  );
  const restaurantSlug = await uniqueSlug(input.restaurantName, async (slug) =>
    Boolean(await prisma.restaurant.findUnique({ where: { slug } })),
  );

  const passwordHash = await hashPassword(input.password);

  const { user, restaurant } = await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: { name: input.organizationName, slug: orgSlug, supportEmail: input.email },
    });

    const createdUser = await tx.user.create({
      data: {
        organizationId: organization.id,
        email: input.email,
        passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        jobTitle: 'Owner',
        emailVerifiedAt: new Date(),
      },
    });

    const createdRestaurant = await tx.restaurant.create({
      data: {
        organizationId: organization.id,
        name: input.restaurantName,
        slug: restaurantSlug,
        serviceModel: input.serviceModel as ServiceModel,
        status: 'ONBOARDING',
        email: input.email,
        phone: input.phone,
      },
    });

    await tx.membership.create({
      data: { userId: createdUser.id, restaurantId: createdRestaurant.id, role: Role.OWNER },
    });

    await seedStarterRestaurant(tx, createdRestaurant.id, input.serviceModel as ServiceModel);

    return { user: createdUser, restaurant: createdRestaurant };
  });

  const tokens = await issueSession(user, context);
  return { tokens, user: await loadSessionUser(user.id), restaurantId: restaurant.id };
}

export async function login(email: string, password: string, context: SessionContext = {}) {
  const user = await prisma.user.findUnique({ where: { email } });
  // Compare against a dummy hash when the user is missing so the response time
  // does not reveal whether the email exists.
  const hash = user?.passwordHash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin';
  const valid = await verifyPassword(password, hash);

  if (!user || !valid) throw ApiError.unauthorized('That email or password is not correct');
  if (!user.isActive) throw ApiError.forbidden('This account has been deactivated');

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const tokens = await issueSession(user, context);
  return { tokens, user: await loadSessionUser(user.id) };
}

/** Quick POS sign-in: matches a 4-6 digit PIN against active staff at a location. */
export async function loginWithPin(restaurantId: string, pin: string, context: SessionContext = {}) {
  const memberships = await prisma.membership.findMany({
    where: { restaurantId },
    select: { user: { select: { id: true, email: true, organizationId: true, pin: true, isActive: true } } },
  });

  for (const { user } of memberships) {
    if (!user.pin || !user.isActive) continue;
    if (await verifyPassword(pin, user.pin)) {
      await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      const tokens = await issueSession(user, context);
      return { tokens, user: await loadSessionUser(user.id) };
    }
  }

  throw ApiError.unauthorized('That PIN was not recognized');
}

export async function refresh(token: string, context: SessionContext = {}) {
  const payload = verifyRefreshToken(token);
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(token) } });

  if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
    throw ApiError.unauthorized('Your session has expired. Please sign in again.');
  }

  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user || !user.isActive) throw ApiError.unauthorized('Account is not active');

  // Rotate: the presented token is retired as soon as a new one is issued.
  await prisma.refreshToken.update({
    where: { id: stored.id },
    data: { revokedAt: new Date() },
  });

  const tokens = await issueSession(user, context);
  return { tokens, user: await loadSessionUser(user.id) };
}

export async function logout(token?: string) {
  if (!token) return;
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function logoutAll(userId: string) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Always resolves, so the endpoint cannot be used to enumerate accounts.
 * Returns the raw token only outside production, where there is no mail transport.
 */
export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return { token: undefined };

  const token = randomToken(32);
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });

  return { token: env.isProduction ? undefined : token };
}

export async function resetPassword(token: string, password: string) {
  const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw ApiError.badRequest('That reset link is invalid or has expired');
  }

  const passwordHash = await hashPassword(password);
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
    prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw ApiError.notFound('User not found');

  const valid = await verifyPassword(current, user.passwordHash);
  if (!valid) throw ApiError.badRequest('Your current password is not correct');

  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(next) },
  });
  await logoutAll(userId);
}
