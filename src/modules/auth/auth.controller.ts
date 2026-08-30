import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { ok } from '../../lib/http';
import { ApiError } from '../../lib/errors';
import { env } from '../../config/env';
import { ttlToMs } from '../../lib/jwt';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../middleware/auth';
import { authIpLimiter, authLimiter } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import * as authService from './auth.service';
import { publicUserSelect } from './auth.service';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  pinLoginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
} from './auth.schema';

export const authRouter = Router();

// Every auth route sits behind the per-IP backstop; the credential routes add
// the tighter per-account limiter on top.
authRouter.use(authIpLimiter);

const refreshCookie = 'refreshToken';

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? ('none' as const) : ('lax' as const),
    maxAge: ttlToMs(env.jwt.refreshTtl),
    path: '/',
  };
}

function context(req: import('express').Request) {
  return { userAgent: req.headers['user-agent'], ip: req.ip };
}

authRouter.post(
  '/register',
  authLimiter,
  validate({ body: registerSchema }),
  asyncHandler(async (req, res) => {
    const result = await authService.register(req.body, context(req));
    res.cookie(refreshCookie, result.tokens.refreshToken, cookieOptions());
    ok(res, result, 201);
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req, res) => {
    const result = await authService.login(req.body.email, req.body.password, context(req));
    res.cookie(refreshCookie, result.tokens.refreshToken, cookieOptions());
    ok(res, result);
  }),
);

authRouter.post(
  '/pin-login',
  authLimiter,
  validate({ body: pinLoginSchema }),
  asyncHandler(async (req, res) => {
    const result = await authService.loginWithPin(req.body.restaurantId, req.body.pin, context(req));
    res.cookie(refreshCookie, result.tokens.refreshToken, cookieOptions());
    ok(res, result);
  }),
);

authRouter.post(
  '/refresh',
  validate({ body: refreshSchema }),
  asyncHandler(async (req, res) => {
    const token = req.body.refreshToken || req.cookies?.[refreshCookie];
    if (!token) throw ApiError.unauthorized('No refresh token provided');
    const result = await authService.refresh(token, context(req));
    res.cookie(refreshCookie, result.tokens.refreshToken, cookieOptions());
    ok(res, result);
  }),
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await authService.logout(req.body?.refreshToken || req.cookies?.[refreshCookie]);
    res.clearCookie(refreshCookie, { ...cookieOptions(), maxAge: undefined });
    ok(res, { success: true });
  }),
);

authRouter.post(
  '/logout-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    await authService.logoutAll(req.user!.id);
    res.clearCookie(refreshCookie, { ...cookieOptions(), maxAge: undefined });
    ok(res, { success: true });
  }),
);

authRouter.post(
  '/forgot-password',
  authLimiter,
  validate({ body: forgotPasswordSchema }),
  asyncHandler(async (req, res) => {
    const result = await authService.requestPasswordReset(req.body.email);
    ok(res, {
      message: 'If an account exists for that email, a reset link is on its way.',
      // Development convenience only — never populated in production.
      ...(result.token ? { devToken: result.token } : {}),
    });
  }),
);

authRouter.post(
  '/reset-password',
  authLimiter,
  validate({ body: resetPasswordSchema }),
  asyncHandler(async (req, res) => {
    await authService.resetPassword(req.body.token, req.body.password);
    ok(res, { message: 'Your password has been updated. You can sign in now.' });
  }),
);

authRouter.post(
  '/change-password',
  requireAuth,
  validate({ body: changePasswordSchema }),
  asyncHandler(async (req, res) => {
    await authService.changePassword(req.user!.id, req.body.currentPassword, req.body.newPassword);
    ok(res, { message: 'Password updated. Please sign in again.' });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    ok(res, await authService.loadSessionUser(req.user!.id));
  }),
);

authRouter.patch(
  '/me',
  requireAuth,
  validate({ body: updateProfileSchema }),
  asyncHandler(async (req, res) => {
    await prisma.user.update({
      where: { id: req.user!.id },
      data: req.body,
      select: publicUserSelect,
    });
    ok(res, await authService.loadSessionUser(req.user!.id));
  }),
);

authRouter.get(
  '/sessions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessions = await prisma.refreshToken.findMany({
      where: { userId: req.user!.id, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, userAgent: true, ip: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
    });
    ok(res, sessions);
  }),
);

authRouter.delete(
  '/sessions/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await prisma.refreshToken.updateMany({
      where: { id: req.params.id, userId: req.user!.id },
      data: { revokedAt: new Date() },
    });
    ok(res, { success: true });
  }),
);
