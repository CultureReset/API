import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { authLimiter } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';

/** "Request a demo" submissions from the marketing site. */
export const leadRouter = Router();

leadRouter.post(
  '/',
  authLimiter,
  validate({
    body: z.object({
      firstName: z.string().trim().min(1).max(60),
      lastName: z.string().trim().min(1).max(60),
      email: z.string().trim().toLowerCase().email('Enter a valid email address'),
      phone: z.string().trim().max(32).optional(),
      restaurantName: z.string().trim().max(120).optional(),
      locations: z.string().trim().max(40).optional(),
      serviceModel: z.string().trim().max(60).optional(),
      message: z.string().trim().max(2000).optional(),
      source: z.string().trim().max(60).default('website'),
    }),
  }),
  asyncHandler(async (req, res) => {
    await prisma.lead.create({ data: req.body });
    ok(
      res,
      { message: 'Thanks — a specialist will reach out within one business day.' },
      201,
    );
  }),
);
