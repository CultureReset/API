/**
 * Seeds a demo organization with two locations, staff, 90 days of order
 * history, inventory, guests and campaigns — enough for every dashboard
 * screen to render real numbers.
 *
 * Run with: npm run seed   (or npm run db:reset to wipe first)
 */
import { PrismaClient, type Prisma, type Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { seedStarterRestaurant } from '../src/modules/restaurants/restaurant.defaults';

const prisma = new PrismaClient();

const DEMO_PASSWORD = 'Toast1234';
const DAYS_OF_HISTORY = 90;

function randomInt(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick<T>(items: T[]): T {
  return items[randomInt(0, items.length - 1)];
}

function weightedHour() {
  // Lunch and dinner rushes, matching a full-service pattern.
  const distribution = [11, 11, 12, 12, 12, 13, 13, 14, 17, 18, 18, 19, 19, 19, 20, 20, 21];
  return pick(distribution);
}

async function reset() {
  // Order matters only where cascades do not cover the relation.
  await prisma.$transaction([
    prisma.refund.deleteMany(),
    prisma.payment.deleteMany(),
    prisma.orderItemModifier.deleteMany(),
    prisma.orderItem.deleteMany(),
    prisma.orderDiscount.deleteMany(),
    prisma.order.deleteMany(),
    prisma.reservation.deleteMany(),
    prisma.timeEntry.deleteMany(),
    prisma.purchaseOrderLine.deleteMany(),
    prisma.purchaseOrder.deleteMany(),
    prisma.recipeLine.deleteMany(),
    prisma.inventoryItem.deleteMany(),
    prisma.vendor.deleteMany(),
    prisma.campaign.deleteMany(),
    prisma.giftCard.deleteMany(),
    prisma.device.deleteMany(),
    prisma.customer.deleteMany(),
    prisma.membership.deleteMany(),
    prisma.refreshToken.deleteMany(),
    prisma.passwordResetToken.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.lead.deleteMany(),
    prisma.user.deleteMany(),
    prisma.restaurant.deleteMany(),
    prisma.organization.deleteMany(),
  ]);
}

const STAFF: { firstName: string; lastName: string; role: Role; title: string; rate: number; pin: string }[] = [
  { firstName: 'Maya', lastName: 'Chen', role: 'ADMIN', title: 'General Manager', rate: 3200, pin: '1234' },
  { firstName: 'Andre', lastName: 'Okafor', role: 'MANAGER', title: 'Floor Manager', rate: 2600, pin: '2345' },
  { firstName: 'Priya', lastName: 'Raman', role: 'SERVER', title: 'Server', rate: 1100, pin: '3456' },
  { firstName: 'Diego', lastName: 'Marín', role: 'SERVER', title: 'Server', rate: 1100, pin: '4567' },
  { firstName: 'Sam', lastName: 'Whitfield', role: 'BARTENDER', title: 'Bartender', rate: 1500, pin: '5678' },
  { firstName: 'Nour', lastName: 'Haddad', role: 'KITCHEN', title: 'Line Cook', rate: 1900, pin: '6789' },
  { firstName: 'Tess', lastName: 'Alvarez', role: 'CASHIER', title: 'Cashier', rate: 1600, pin: '7890' },
];

const GUESTS = [
  ['Jordan', 'Blake'], ['Riley', 'Nakamura'], ['Casey', 'Moreau'], ['Avery', 'Sørensen'],
  ['Devon', 'Patel'], ['Quinn', 'Ferreira'], ['Rowan', 'Kowalski'], ['Sage', 'Ibrahim'],
  ['Emerson', 'Lindqvist'], ['Harper', 'Oyelaran'], ['Kai', 'Delgado'], ['Milan', 'Rossi'],
];

const INVENTORY = [
  { name: 'Ribeye, 12oz', unit: 'lb', par: 60, cost: 1450 },
  { name: 'Atlantic Salmon', unit: 'lb', par: 40, cost: 1200 },
  { name: 'Chicken Breast', unit: 'lb', par: 50, cost: 480 },
  { name: 'Yukon Potatoes', unit: 'lb', par: 80, cost: 130 },
  { name: 'Mixed Greens', unit: 'case', par: 12, cost: 2600 },
  { name: 'Heavy Cream', unit: 'qt', par: 20, cost: 420 },
  { name: 'Olive Oil', unit: 'liter', par: 15, cost: 1900 },
  { name: 'House Red Wine', unit: 'bottle', par: 48, cost: 900 },
  { name: 'Draft Pilsner Keg', unit: 'keg', par: 6, cost: 14500 },
  { name: 'To-go Containers', unit: 'case', par: 10, cost: 3400 },
];

async function seedLocation(
  organizationId: string,
  name: string,
  slug: string,
  serviceModel: 'FULL_SERVICE' | 'CAFE_BAKERY',
  address: { line1: string; city: string; state: string; zip: string },
) {
  const restaurant = await prisma.restaurant.create({
    data: {
      organizationId,
      name,
      slug,
      serviceModel,
      status: 'ACTIVE',
      description:
        serviceModel === 'FULL_SERVICE'
          ? 'Seasonal American cooking, an open kitchen, and a bar that stays busy until close.'
          : 'Small-batch coffee, morning pastries, and a lunch counter.',
      email: `hello@${slug}.example.com`,
      phone: '(617) 555-0142',
      addressLine1: address.line1,
      city: address.city,
      state: address.state,
      postalCode: address.zip,
      onlineOrderingEnabled: true,
      deliveryEnabled: true,
      curbsideEnabled: true,
      deliveryFeeCents: 399,
      deliveryMinimumCents: 1500,
      autoGratuityPercent: 20,
      autoGratuityPartySize: 6,
    },
  });

  await prisma.$transaction(async (tx) => {
    await seedStarterRestaurant(tx as Prisma.TransactionClient, restaurant.id, serviceModel);
  });

  return restaurant;
}

async function main() {
  console.log('Resetting database…');
  await reset();

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  console.log('Creating organization…');
  const organization = await prisma.organization.create({
    data: {
      name: 'Harbor & Vine Hospitality',
      slug: 'harbor-and-vine',
      legalName: 'Harbor & Vine Hospitality LLC',
      supportEmail: 'owner@harborandvine.com',
      phone: '(617) 555-0100',
      timezone: 'America/New_York',
    },
  });

  console.log('Creating locations…');
  const flagship = await seedLocation(organization.id, 'Harbor & Vine', 'harbor-and-vine-seaport', 'FULL_SERVICE', {
    line1: '210 Seaport Blvd',
    city: 'Boston',
    state: 'MA',
    zip: '02210',
  });
  const cafe = await seedLocation(organization.id, 'Vine Coffee Bar', 'vine-coffee-bar', 'CAFE_BAKERY', {
    line1: '48 Newbury St',
    city: 'Boston',
    state: 'MA',
    zip: '02116',
  });

  console.log('Creating users…');
  const owner = await prisma.user.create({
    data: {
      organizationId: organization.id,
      email: 'owner@harborandvine.com',
      passwordHash,
      firstName: 'Alex',
      lastName: 'Rivera',
      phone: '(617) 555-0100',
      jobTitle: 'Owner',
      hourlyRateCents: 0,
      pin: await bcrypt.hash('1111', 10),
      emailVerifiedAt: new Date(),
    },
  });

  await prisma.membership.createMany({
    data: [
      { userId: owner.id, restaurantId: flagship.id, role: 'OWNER' },
      { userId: owner.id, restaurantId: cafe.id, role: 'OWNER' },
    ],
  });

  const staff = [];
  for (const person of STAFF) {
    const user = await prisma.user.create({
      data: {
        organizationId: organization.id,
        email: `${person.firstName.toLowerCase()}@harborandvine.com`,
        passwordHash,
        firstName: person.firstName,
        lastName: person.lastName,
        jobTitle: person.title,
        hourlyRateCents: person.rate,
        pin: await bcrypt.hash(person.pin, 10),
        emailVerifiedAt: new Date(),
      },
    });
    await prisma.membership.create({
      data: { userId: user.id, restaurantId: flagship.id, role: person.role },
    });
    staff.push({ ...user, role: person.role });
  }

  console.log('Creating guests…');
  const customers = [];
  for (const [firstName, lastName] of GUESTS) {
    customers.push(
      await prisma.customer.create({
        data: {
          organizationId: organization.id,
          firstName,
          lastName,
          email: `${firstName.toLowerCase()}.${lastName.toLowerCase().replace(/[^a-z]/g, '')}@example.com`,
          phone: `(617) 555-0${randomInt(100, 999)}`,
          marketingOptIn: Math.random() > 0.3,
        },
      }),
    );
  }

  console.log('Creating vendors and inventory…');
  const vendors = await Promise.all(
    ['Coastal Provisions', 'Bay State Produce', 'Northeast Beverage'].map((name) =>
      prisma.vendor.create({
        data: {
          restaurantId: flagship.id,
          name,
          contactName: 'Sales Desk',
          email: `orders@${name.toLowerCase().replace(/\s+/g, '')}.example.com`,
          phone: `(617) 555-0${randomInt(100, 999)}`,
        },
      }),
    ),
  );

  for (const item of INVENTORY) {
    await prisma.inventoryItem.create({
      data: {
        restaurantId: flagship.id,
        vendorId: pick(vendors).id,
        name: item.name,
        unit: item.unit,
        parLevel: item.par,
        reorderPoint: Math.round(item.par * 0.25),
        quantityOnHand: randomInt(0, Math.round(item.par * 1.2)),
        unitCostCents: item.cost,
      },
    });
  }

  console.log('Creating campaigns and gift cards…');
  await prisma.campaign.createMany({
    data: [
      {
        restaurantId: flagship.id,
        name: 'Fall Tasting Menu Launch',
        channel: 'EMAIL',
        subject: 'The fall menu is here',
        body: 'Twelve new dishes, one short season. Book your table.',
        status: 'COMPLETED',
        audience: 'ALL',
        sentAt: new Date(Date.now() - 21 * 86_400_000),
        recipients: 2840,
        opens: 1204,
        clicks: 386,
        revenueCents: 1_248_000,
      },
      {
        restaurantId: flagship.id,
        name: 'Lapsed Guest Win-back',
        channel: 'EMAIL',
        subject: 'We saved you a seat',
        status: 'ACTIVE',
        audience: 'LAPSED',
        recipients: 640,
        opens: 210,
        clicks: 74,
        revenueCents: 186_000,
      },
      {
        restaurantId: flagship.id,
        name: 'Weekend Brunch SMS',
        channel: 'SMS',
        status: 'DRAFT',
        audience: 'LOYALTY',
      },
    ],
  });

  for (let i = 0; i < 6; i += 1) {
    const amount = pick([2500, 5000, 7500, 10000]);
    await prisma.giftCard.create({
      data: {
        organizationId: organization.id,
        customerId: pick(customers).id,
        code: `GC-${String(100000 + i * 7919).padStart(8, '0')}`,
        initialCents: amount,
        balanceCents: Math.random() > 0.4 ? amount : randomInt(0, amount),
      },
    });
  }

  console.log(`Generating ${DAYS_OF_HISTORY} days of orders…`);
  const menuItems = await prisma.menuItem.findMany({
    where: { menuGroup: { menu: { restaurantId: flagship.id } } },
    include: { taxRate: true },
  });
  const tables = await prisma.restaurantTable.findMany({ where: { restaurantId: flagship.id } });
  const diningOptions = await prisma.diningOption.findMany({ where: { restaurantId: flagship.id } });
  const dineIn = diningOptions.find((d) => d.orderType === 'DINE_IN')!;
  const servers = staff.filter((s) => ['SERVER', 'BARTENDER', 'CASHIER'].includes(s.role));
  const taxPercent = 8.25;

  let orderNumber = 1000;

  for (let dayOffset = DAYS_OF_HISTORY; dayOffset >= 0; dayOffset -= 1) {
    const day = new Date();
    day.setDate(day.getDate() - dayOffset);
    if (day.getDay() === 1) continue; // closed Mondays

    const isWeekend = day.getDay() === 5 || day.getDay() === 6;
    const orderCount = isWeekend ? randomInt(38, 62) : randomInt(20, 40);

    for (let i = 0; i < orderCount; i += 1) {
      const createdAt = new Date(day);
      createdAt.setHours(weightedHour(), randomInt(0, 59), randomInt(0, 59), 0);

      const channel = Math.random() < 0.22 ? 'ONLINE' : 'POS';
      const type =
        channel === 'ONLINE'
          ? pick(['TAKEOUT', 'DELIVERY'] as const)
          : pick(['DINE_IN', 'DINE_IN', 'DINE_IN', 'TAKEOUT'] as const);

      const lineCount = randomInt(1, 5);
      const lines = Array.from({ length: lineCount }, () => {
        const item = pick(menuItems);
        const quantity = randomInt(1, 2);
        const totalCents = item.priceCents * quantity;
        return {
          menuItemId: item.id,
          name: item.name,
          quantity,
          unitPriceCents: item.priceCents,
          modifiersCents: 0,
          taxCents: item.isTaxable ? Math.round((totalCents * taxPercent) / 100) : 0,
          totalCents,
          sentAt: createdAt,
        };
      });

      const subtotalCents = lines.reduce((s, l) => s + l.totalCents, 0);
      const taxCents = lines.reduce((s, l) => s + l.taxCents, 0);
      const discountCents = Math.random() < 0.08 ? Math.round(subtotalCents * 0.1) : 0;
      const totalCents = subtotalCents - discountCents + taxCents;
      const guestCount = type === 'DINE_IN' ? randomInt(1, 6) : 1;
      const tipCents = Math.random() < 0.85 ? Math.round(subtotalCents * (0.15 + Math.random() * 0.1)) : 0;
      const customer = Math.random() < 0.35 ? pick(customers) : null;
      const method = channel === 'ONLINE' ? 'CARD' : pick(['CARD', 'CARD', 'CARD', 'CASH'] as const);

      orderNumber += 1;

      await prisma.order.create({
        data: {
          restaurantId: flagship.id,
          orderNumber,
          channel,
          type,
          status: 'COMPLETED',
          fulfillment: 'FULFILLED',
          diningOptionId: dineIn.id,
          tableId: type === 'DINE_IN' ? pick(tables).id : null,
          serverId: pick(servers).id,
          customerId: customer?.id,
          guestCount,
          guestName: customer ? `${customer.firstName} ${customer.lastName}` : null,
          subtotalCents,
          discountCents,
          taxCents,
          tipCents,
          totalCents,
          paidCents: totalCents,
          openedAt: createdAt,
          closedAt: new Date(createdAt.getTime() + randomInt(20, 95) * 60_000),
          createdAt,
          updatedAt: createdAt,
          items: { create: lines },
          payments: {
            create: {
              restaurantId: flagship.id,
              method,
              status: 'CAPTURED',
              amountCents: totalCents,
              tipCents,
              cardBrand: method === 'CARD' ? pick(['VISA', 'MASTERCARD', 'AMEX']) : null,
              cardLast4: method === 'CARD' ? String(randomInt(1000, 9999)) : null,
              reference: `PMT-${orderNumber}-${randomInt(1000, 9999)}`,
              processedAt: createdAt,
              createdAt,
            },
          },
        },
      });

      if (customer) {
        await prisma.customer.update({
          where: { id: customer.id },
          data: {
            visitCount: { increment: 1 },
            totalSpentCents: { increment: totalCents },
            loyaltyPoints: { increment: Math.floor(totalCents / 100) },
            lastVisitAt: createdAt,
          },
        });
      }
    }

    // A few shifts per service day.
    for (const person of staff.slice(0, 5)) {
      const clockIn = new Date(day);
      clockIn.setHours(isWeekend ? 10 : 11, randomInt(0, 30), 0, 0);
      const clockOut = new Date(clockIn.getTime() + randomInt(6, 10) * 3_600_000);
      await prisma.timeEntry.create({
        data: {
          restaurantId: flagship.id,
          userId: person.id,
          status: 'CLOCKED_OUT',
          clockInAt: clockIn,
          clockOutAt: clockOut,
          breakMinutes: 30,
          jobTitle: person.jobTitle,
          hourlyRateCents: person.hourlyRateCents,
          declaredTipsCents: randomInt(4000, 22000),
          createdAt: clockIn,
        },
      });
    }
  }

  console.log('Opening a few live checks…');
  const openTables = tables.slice(0, 4);
  for (const table of openTables) {
    orderNumber += 1;
    const item = pick(menuItems);
    const quantity = randomInt(1, 3);
    const totalCents = item.priceCents * quantity;
    const taxCents = Math.round((totalCents * taxPercent) / 100);

    await prisma.order.create({
      data: {
        restaurantId: flagship.id,
        orderNumber,
        channel: 'POS',
        type: 'DINE_IN',
        status: pick(['OPEN', 'SENT', 'IN_PROGRESS'] as const),
        fulfillment: 'PREPARING',
        diningOptionId: dineIn.id,
        tableId: table.id,
        serverId: pick(servers).id,
        guestCount: randomInt(2, 5),
        subtotalCents: totalCents,
        taxCents,
        totalCents: totalCents + taxCents,
        items: {
          create: [
            {
              menuItemId: item.id,
              name: item.name,
              quantity,
              unitPriceCents: item.priceCents,
              taxCents,
              totalCents,
              sentAt: new Date(),
            },
          ],
        },
      },
    });
    await prisma.restaurantTable.update({ where: { id: table.id }, data: { status: 'SEATED' } });
  }

  // Two people currently on shift, so the dashboard shows live labor.
  for (const person of staff.slice(0, 2)) {
    await prisma.timeEntry.create({
      data: {
        restaurantId: flagship.id,
        userId: person.id,
        status: 'CLOCKED_IN',
        clockInAt: new Date(Date.now() - randomInt(1, 5) * 3_600_000),
        jobTitle: person.jobTitle,
        hourlyRateCents: person.hourlyRateCents,
      },
    });
  }

  await prisma.device.updateMany({
    where: { restaurantId: flagship.id },
    data: { status: 'ONLINE', lastSeenAt: new Date() },
  });

  const orderTotal = await prisma.order.count();
  console.log('\n✔ Seed complete');
  console.log(`  Organization : ${organization.name}`);
  console.log(`  Locations    : ${flagship.name}, ${cafe.name}`);
  console.log(`  Orders       : ${orderTotal}`);
  console.log('\n  Sign in with:');
  console.log(`    owner@harborandvine.com / ${DEMO_PASSWORD}   (Owner)`);
  console.log(`    maya@harborandvine.com  / ${DEMO_PASSWORD}   (Admin)`);
  console.log(`    priya@harborandvine.com / ${DEMO_PASSWORD}   (Server)`);
  console.log(`  POS PIN: 1111 (owner), 1234 (Maya), 3456 (Priya)\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
