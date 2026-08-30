import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/errors';
import { ok } from '../../lib/http';
import { randomToken } from '../../lib/jwt';
import { prisma } from '../../lib/prisma';
import { validate } from '../../middleware/validate';
import { nextOrderNumber, orderInclude, priceOrder, type DraftLine } from '../orders/order.service';

/**
 * Public, unauthenticated guest-ordering surface. Everything here is scoped by
 * the restaurant's public slug and only exposes menu data marked available.
 */
export const storefrontRouter = Router();

/** Public restaurant profile + live menu. */
storefrontRouter.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: req.params.slug },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        logoUrl: true,
        heroImageUrl: true,
        phone: true,
        email: true,
        addressLine1: true,
        addressLine2: true,
        city: true,
        state: true,
        postalCode: true,
        currency: true,
        timezone: true,
        serviceModel: true,
        status: true,
        onlineOrderingEnabled: true,
        deliveryEnabled: true,
        curbsideEnabled: true,
        tippingEnabled: true,
        defaultPrepMinutes: true,
        deliveryFeeCents: true,
        deliveryMinimumCents: true,
        hours: { orderBy: { dayOfWeek: 'asc' } },
      },
    });

    if (!restaurant || restaurant.status === 'CLOSED') {
      throw ApiError.notFound('We could not find that restaurant');
    }

    const menus = await prisma.menu.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        name: true,
        description: true,
        availableFrom: true,
        availableTo: true,
        groups: {
          where: { isActive: true },
          orderBy: { position: 'asc' },
          select: {
            id: true,
            name: true,
            description: true,
            items: {
              where: { status: { not: 'HIDDEN' } },
              orderBy: { position: 'asc' },
              select: {
                id: true,
                name: true,
                description: true,
                priceCents: true,
                imageUrl: true,
                calories: true,
                allergens: true,
                tags: true,
                popular: true,
                status: true,
                modifierGroups: {
                  orderBy: { position: 'asc' },
                  select: {
                    modifierGroup: {
                      select: {
                        id: true,
                        name: true,
                        minSelections: true,
                        maxSelections: true,
                        isRequired: true,
                        modifiers: {
                          where: { status: 'AVAILABLE' },
                          orderBy: { position: 'asc' },
                          select: { id: true, name: true, priceCents: true, isDefault: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    ok(res, { restaurant, menus });
  }),
);

/** Price a guest cart before checkout. */
storefrontRouter.post(
  '/:slug/quote',
  validate({
    body: z.object({
      items: z
        .array(
          z.object({
            menuItemId: z.string().min(1),
            quantity: z.number().int().min(1).max(50).default(1),
            modifierIds: z.array(z.string()).max(30).default([]),
            notes: z.string().max(300).nullish(),
          }),
        )
        .max(100),
    }),
  }),
  asyncHandler(async (req, res) => {
    const restaurant = await prisma.restaurant.findUnique({ where: { slug: req.params.slug } });
    if (!restaurant) throw ApiError.notFound('We could not find that restaurant');
    ok(res, await priceOrder(restaurant.id, req.body.items as DraftLine[]));
  }),
);

/** Places a guest order. Payment is captured as a single tender on submit. */
storefrontRouter.post(
  '/:slug/orders',
  validate({
    body: z.object({
      type: z.enum(['TAKEOUT', 'DELIVERY', 'CURBSIDE']).default('TAKEOUT'),
      guestName: z.string().trim().min(1).max(120),
      guestPhone: z.string().trim().min(7).max(32),
      guestEmail: z.string().trim().toLowerCase().email().nullish(),
      deliveryAddress: z.string().max(300).nullish(),
      notes: z.string().max(1000).nullish(),
      scheduledFor: z.coerce.date().nullish(),
      tipCents: z.number().int().min(0).max(10_000_000).default(0),
      payment: z
        .object({
          method: z.enum(['CARD', 'CASH']).default('CARD'),
          cardLast4: z.string().regex(/^\d{4}$/).optional(),
          cardBrand: z.string().max(20).optional(),
        })
        .default({ method: 'CARD' }),
      items: z
        .array(
          z.object({
            menuItemId: z.string().min(1),
            quantity: z.number().int().min(1).max(50).default(1),
            modifierIds: z.array(z.string()).max(30).default([]),
            notes: z.string().max(300).nullish(),
          }),
        )
        .min(1, 'Your cart is empty')
        .max(100),
    }),
  }),
  asyncHandler(async (req, res) => {
    const body = req.body as Record<string, any>;
    const restaurant = await prisma.restaurant.findUnique({ where: { slug: req.params.slug } });

    if (!restaurant) throw ApiError.notFound('We could not find that restaurant');
    if (!restaurant.onlineOrderingEnabled) {
      throw ApiError.conflict('This restaurant is not accepting online orders right now');
    }
    if (body.type === 'DELIVERY' && !restaurant.deliveryEnabled) {
      throw ApiError.badRequest('This restaurant does not offer delivery');
    }
    if (body.type === 'DELIVERY' && !body.deliveryAddress) {
      throw ApiError.badRequest('Enter a delivery address');
    }

    const quote = await priceOrder(restaurant.id, body.items as DraftLine[]);

    const deliveryFee = body.type === 'DELIVERY' ? restaurant.deliveryFeeCents : 0;
    if (body.type === 'DELIVERY' && quote.subtotalCents < restaurant.deliveryMinimumCents) {
      throw ApiError.badRequest(
        `Delivery orders have a ${(restaurant.deliveryMinimumCents / 100).toFixed(2)} minimum`,
      );
    }

    const totalCents = quote.totalCents + deliveryFee;

    const order = await prisma.$transaction(async (tx) => {
      // Link the order to a guest record so online orders build the CRM too.
      let customerId: string | undefined;
      if (body.guestEmail) {
        const [firstName, ...rest] = String(body.guestName).split(' ');
        const customer = await tx.customer.upsert({
          where: {
            organizationId_email: {
              organizationId: restaurant.organizationId,
              email: body.guestEmail,
            },
          },
          update: { phone: body.guestPhone },
          create: {
            organizationId: restaurant.organizationId,
            email: body.guestEmail,
            firstName: firstName || body.guestName,
            lastName: rest.join(' ') || '',
            phone: body.guestPhone,
          },
        });
        customerId = customer.id;
      }

      const created = await tx.order.create({
        data: {
          restaurantId: restaurant.id,
          orderNumber: await nextOrderNumber(tx, restaurant.id),
          channel: 'ONLINE',
          type: body.type,
          status: 'SENT',
          fulfillment: 'PREPARING',
          customerId,
          guestCount: 1,
          guestName: body.guestName,
          guestPhone: body.guestPhone,
          guestEmail: body.guestEmail ?? undefined,
          deliveryAddress: body.deliveryAddress ?? undefined,
          notes: body.notes ?? undefined,
          scheduledFor: body.scheduledFor ?? undefined,
          subtotalCents: quote.subtotalCents,
          discountCents: quote.discountCents,
          serviceChargeCents: quote.serviceChargeCents + deliveryFee,
          taxCents: quote.taxCents,
          tipCents: body.tipCents,
          totalCents,
          paidCents: totalCents,
          items: {
            create: quote.lines.map((line) => ({
              menuItemId: line.menuItemId,
              name: line.name,
              quantity: line.quantity,
              unitPriceCents: line.unitPriceCents,
              modifiersCents: line.modifiersCents,
              taxCents: line.taxCents,
              totalCents: line.totalCents,
              notes: line.notes,
              sentAt: new Date(),
              modifiers: {
                create: line.modifiers.map((m) => ({
                  modifierId: m.modifierId,
                  name: m.name,
                  priceCents: m.priceCents,
                })),
              },
            })),
          },
          payments: {
            create: {
              restaurantId: restaurant.id,
              method: body.payment.method,
              status: 'CAPTURED',
              amountCents: totalCents,
              tipCents: body.tipCents,
              cardBrand: body.payment.method === 'CARD' ? body.payment.cardBrand ?? 'VISA' : null,
              cardLast4: body.payment.method === 'CARD' ? body.payment.cardLast4 ?? '4242' : null,
              reference: `PMT-${randomToken(8).toUpperCase()}`,
            },
          },
        },
        include: orderInclude,
      });

      return created;
    });

    ok(
      res,
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        // `totalCents` excludes the tip, matching how checks are totalled
        // everywhere else. `amountChargedCents` is what actually hit the card,
        // and is the number to show the guest.
        totalCents: order.totalCents,
        tipCents: order.tipCents,
        amountChargedCents: order.totalCents + order.tipCents,
        estimatedReadyMinutes: restaurant.defaultPrepMinutes,
        order,
      },
      201,
    );
  }),
);

/** Guest order tracking — requires the phone number used at checkout. */
storefrontRouter.get(
  '/:slug/orders/:orderId',
  validate({ query: z.object({ phone: z.string().min(4).max(32) }) }),
  asyncHandler(async (req, res) => {
    const phone = (req.query as { phone: string }).phone;
    const order = await prisma.order.findFirst({
      where: {
        id: req.params.orderId,
        restaurant: { slug: req.params.slug },
        guestPhone: phone,
      },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        fulfillment: true,
        type: true,
        totalCents: true,
        createdAt: true,
        scheduledFor: true,
        items: { select: { name: true, quantity: true, totalCents: true } },
        restaurant: { select: { name: true, phone: true, defaultPrepMinutes: true } },
      },
    });

    if (!order) throw ApiError.notFound('We could not find that order');
    ok(res, order);
  }),
);
