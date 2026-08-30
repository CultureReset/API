import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password is too long')
  .regex(/[a-z]/, 'Include at least one lowercase letter')
  .regex(/[A-Z]/, 'Include at least one uppercase letter')
  .regex(/[0-9]/, 'Include at least one number');

export const registerSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(60),
  lastName: z.string().trim().min(1, 'Last name is required').max(60),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: passwordSchema,
  phone: z.string().trim().max(32).optional(),
  organizationName: z.string().trim().min(1, 'Business name is required').max(120),
  restaurantName: z.string().trim().min(1, 'Restaurant name is required').max(120),
  serviceModel: z
    .enum([
      'FULL_SERVICE',
      'QUICK_SERVICE',
      'CAFE_BAKERY',
      'BAR_NIGHTCLUB',
      'PIZZA',
      'FOOD_TRUCK',
      'FINE_DINING',
      'RETAIL',
    ])
    .default('FULL_SERVICE'),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const pinLoginSchema = z.object({
  restaurantId: z.string().min(1),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits'),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

export const updateProfileSchema = z.object({
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  avatarUrl: z.string().url().nullable().optional(),
  jobTitle: z.string().trim().max(80).nullable().optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
