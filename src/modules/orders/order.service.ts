import { Prisma, type OrderStatus } from '@prisma/client';
import { ApiError } from '../../lib/errors';
import { percentOf, roundCents } from '../../lib/money';
import { prisma } from '../../lib/prisma';

export interface DraftLine {
  menuItemId: string;
  quantity: number;
  notes?: string | null;
  seatNumber?: number | null;
  course?: string | null;
  modifierIds?: string[];
}

export interface PricedLine {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  modifiersCents: number;
  taxCents: number;
  totalCents: number;
  notes?: string | null;
  seatNumber?: number | null;
  course?: string | null;
  modifiers: { modifierId: string; name: string; priceCents: number }[];
}

export interface PricedOrder {
  lines: PricedLine[];
  subtotalCents: number;
  discountCents: number;
  serviceChargeCents: number;
  taxCents: number;
  totalCents: number;
  appliedDiscounts: { discountId: string; name: string; amountCents: number }[];
}

/**
 * Prices a set of lines against live menu data.
 *
 * Order of operations mirrors standard US restaurant accounting:
 *   line total -> check discounts -> service charges -> tax on the
 *   post-discount taxable base -> tip (added separately at payment).
 */
export async function priceOrder(
  restaurantId: string,
  lines: DraftLine[],
  options: { discountIds?: string[]; guestCount?: number } = {},
): Promise<PricedOrder> {
  if (lines.length === 0) {
    return {
      lines: [],
      subtotalCents: 0,
      discountCents: 0,
      serviceChargeCents: 0,
      taxCents: 0,
      totalCents: 0,
      appliedDiscounts: [],
    };
  }

  const menuItems = await prisma.menuItem.findMany({
    where: {
      id: { in: [...new Set(lines.map((l) => l.menuItemId))] },
      menuGroup: { menu: { restaurantId } },
    },
    include: { taxRate: true },
  });
  const itemById = new Map(menuItems.map((i) => [i.id, i]));

  const modifierIds = [...new Set(lines.flatMap((l) => l.modifierIds ?? []))];
  const modifiers = modifierIds.length
    ? await prisma.modifier.findMany({
        where: { id: { in: modifierIds }, modifierGroup: { restaurantId } },
      })
    : [];
  const modifierById = new Map(modifiers.map((m) => [m.id, m]));

  const defaultTax = await prisma.taxRate.findFirst({
    where: { restaurantId, isDefault: true },
  });

  const priced: PricedLine[] = [];
  let subtotalCents = 0;

  for (const line of lines) {
    const item = itemById.get(line.menuItemId);
    if (!item) throw ApiError.badRequest(`Menu item ${line.menuItemId} is not on this menu`);
    if (item.status === 'OUT_OF_STOCK') throw ApiError.conflict(`${item.name} is 86'd right now`);

    const quantity = Math.max(1, Math.trunc(line.quantity));
    const lineModifiers = (line.modifierIds ?? [])
      .map((id) => modifierById.get(id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m))
      .map((m) => ({ modifierId: m.id, name: m.name, priceCents: m.priceCents }));

    const modifiersCents = lineModifiers.reduce((sum, m) => sum + m.priceCents, 0);
    const totalCents = (item.priceCents + modifiersCents) * quantity;

    subtotalCents += totalCents;
    priced.push({
      menuItemId: item.id,
      name: item.name,
      quantity,
      unitPriceCents: item.priceCents,
      modifiersCents: modifiersCents * quantity,
      taxCents: 0, // filled in below, after discounts are known
      totalCents,
      notes: line.notes ?? null,
      seatNumber: line.seatNumber ?? null,
      course: line.course ?? null,
      modifiers: lineModifiers,
    });
  }

  // ---- Discounts (check level) ----
  const appliedDiscounts: PricedOrder['appliedDiscounts'] = [];
  let discountCents = 0;

  if (options.discountIds?.length) {
    const discounts = await prisma.discount.findMany({
      where: { id: { in: options.discountIds }, restaurantId, isActive: true },
    });
    for (const discount of discounts) {
      const amount =
        discount.type === 'PERCENT'
          ? percentOf(subtotalCents - discountCents, discount.amount)
          : Math.min(discount.amount, subtotalCents - discountCents);
      if (amount <= 0) continue;
      discountCents += amount;
      appliedDiscounts.push({ discountId: discount.id, name: discount.name, amountCents: amount });
    }
  }
  discountCents = Math.min(discountCents, subtotalCents);

  // ---- Service charges ----
  const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId } });
  const serviceCharges = await prisma.serviceCharge.findMany({
    where: { restaurantId, isActive: true },
  });

  const discountedSubtotal = subtotalCents - discountCents;
  let serviceChargeCents = 0;

  for (const charge of serviceCharges) {
    // Gratuity charges only apply once the party-size threshold is met.
    if (charge.isGratuity) {
      const threshold = restaurant?.autoGratuityPartySize ?? 0;
      if (!threshold || (options.guestCount ?? 1) < threshold) continue;
    }
    serviceChargeCents += charge.percent
      ? percentOf(discountedSubtotal, charge.percent)
      : charge.amountCents ?? 0;
  }

  // ---- Tax ----
  // Discounts reduce the taxable base proportionally across taxable lines.
  const taxableBase = priced.reduce((sum, line) => {
    const item = itemById.get(line.menuItemId);
    return item?.isTaxable ? sum + line.totalCents : sum;
  }, 0);

  const discountRatio = subtotalCents > 0 ? discountedSubtotal / subtotalCents : 1;
  let taxCents = 0;

  for (const line of priced) {
    const item = itemById.get(line.menuItemId);
    if (!item?.isTaxable) continue;
    const rate = item.taxRate?.ratePercent ?? defaultTax?.ratePercent ?? 0;
    const lineTax = percentOf(roundCents(line.totalCents * discountRatio), rate);
    line.taxCents = lineTax;
    taxCents += lineTax;
  }

  const taxableServiceCharges = serviceCharges
    .filter((c) => c.isTaxable)
    .reduce(
      (sum, c) => sum + (c.percent ? percentOf(discountedSubtotal, c.percent) : c.amountCents ?? 0),
      0,
    );
  if (taxableServiceCharges > 0 && taxableBase > 0) {
    taxCents += percentOf(taxableServiceCharges, defaultTax?.ratePercent ?? 0);
  }

  const totalCents = discountedSubtotal + serviceChargeCents + taxCents;

  return {
    lines: priced,
    subtotalCents,
    discountCents,
    serviceChargeCents,
    taxCents,
    totalCents,
    appliedDiscounts,
  };
}

/** Next per-location order number, allocated inside the caller's transaction. */
export async function nextOrderNumber(tx: Prisma.TransactionClient, restaurantId: string) {
  const last = await tx.order.findFirst({
    where: { restaurantId },
    orderBy: { orderNumber: 'desc' },
    select: { orderNumber: true },
  });
  return (last?.orderNumber ?? 1000) + 1;
}

export const orderInclude = {
  items: { include: { modifiers: true, menuItem: { select: { id: true, name: true, imageUrl: true } } } },
  payments: { include: { refunds: true } },
  discounts: true,
  table: { select: { id: true, name: true, seats: true } },
  server: { select: { id: true, firstName: true, lastName: true } },
  customer: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
  diningOption: { select: { id: true, name: true, orderType: true } },
} satisfies Prisma.OrderInclude;

/** Recomputes stored totals from the order's persisted lines. */
export async function recalculateOrder(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: { where: { voided: false } }, discounts: true, payments: true },
  });
  if (!order) throw ApiError.notFound('Order not found');

  const subtotalCents = order.items.reduce((sum, i) => sum + i.totalCents, 0);
  const discountCents = order.discounts.reduce((sum, d) => sum + d.amountCents, 0);
  const taxCents = order.items.reduce((sum, i) => sum + i.taxCents, 0);
  const paidCents = order.payments
    .filter((p) => p.status === 'CAPTURED' || p.status === 'PARTIALLY_REFUNDED')
    .reduce((sum, p) => sum + p.amountCents - p.refundedCents, 0);
  const tipCents = order.payments.reduce((sum, p) => sum + p.tipCents, 0);

  const totalCents = Math.max(0, subtotalCents - discountCents + order.serviceChargeCents + taxCents);

  return prisma.order.update({
    where: { id: orderId },
    data: { subtotalCents, discountCents, taxCents, totalCents, paidCents, tipCents },
    include: orderInclude,
  });
}

export function isClosable(status: OrderStatus) {
  return status !== 'CANCELED' && status !== 'COMPLETED';
}
