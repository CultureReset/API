import type { Prisma, ServiceModel } from '@prisma/client';

type Tx = Prisma.TransactionClient;

interface StarterGroup {
  name: string;
  items: { name: string; description?: string; price: number; popular?: boolean }[];
}

const STARTER_MENUS: Record<ServiceModel, { menu: string; groups: StarterGroup[] }> = {
  FULL_SERVICE: {
    menu: 'Dinner',
    groups: [
      {
        name: 'Starters',
        items: [
          { name: 'House Salad', description: 'Mixed greens, shaved radish, herb vinaigrette', price: 900 },
          { name: 'Crispy Calamari', description: 'Lemon aioli, pickled chili', price: 1400, popular: true },
          { name: 'Soup of the Day', price: 800 },
        ],
      },
      {
        name: 'Entrées',
        items: [
          { name: 'Pan-Seared Salmon', description: 'Farro, charred broccolini, salsa verde', price: 2900, popular: true },
          { name: 'Braised Short Rib', description: 'Whipped potato, red wine jus', price: 3200 },
          { name: 'Roasted Chicken', description: 'Seasonal vegetables, pan gravy', price: 2400 },
        ],
      },
      {
        name: 'Desserts',
        items: [
          { name: 'Olive Oil Cake', price: 1000 },
          { name: 'Chocolate Pot de Crème', price: 1100 },
        ],
      },
      {
        name: 'Beverages',
        items: [
          { name: 'Draft Beer', price: 800 },
          { name: 'House Red', price: 1200 },
          { name: 'Sparkling Water', price: 500 },
        ],
      },
    ],
  },
  QUICK_SERVICE: {
    menu: 'All Day',
    groups: [
      {
        name: 'Sandwiches',
        items: [
          { name: 'Classic Cheeseburger', price: 1100, popular: true },
          { name: 'Crispy Chicken Sandwich', price: 1200 },
          { name: 'Veggie Wrap', price: 1000 },
        ],
      },
      {
        name: 'Sides',
        items: [
          { name: 'French Fries', price: 400 },
          { name: 'Side Salad', price: 500 },
        ],
      },
      { name: 'Drinks', items: [{ name: 'Fountain Soda', price: 300 }, { name: 'Bottled Water', price: 250 }] },
    ],
  },
  CAFE_BAKERY: {
    menu: 'Café',
    groups: [
      {
        name: 'Espresso',
        items: [
          { name: 'Latte', price: 550, popular: true },
          { name: 'Cappuccino', price: 500 },
          { name: 'Cold Brew', price: 525 },
        ],
      },
      {
        name: 'Bakery',
        items: [
          { name: 'Butter Croissant', price: 450 },
          { name: 'Blueberry Muffin', price: 400 },
          { name: 'Everything Bagel', price: 375 },
        ],
      },
    ],
  },
  BAR_NIGHTCLUB: {
    menu: 'Bar',
    groups: [
      {
        name: 'Cocktails',
        items: [
          { name: 'Old Fashioned', price: 1500, popular: true },
          { name: 'Margarita', price: 1400 },
          { name: 'Espresso Martini', price: 1600 },
        ],
      },
      { name: 'Beer & Wine', items: [{ name: 'Draft Pilsner', price: 800 }, { name: 'Glass of Wine', price: 1300 }] },
      { name: 'Snacks', items: [{ name: 'Bar Nuts', price: 600 }, { name: 'Loaded Fries', price: 1100 }] },
    ],
  },
  PIZZA: {
    menu: 'Pizzeria',
    groups: [
      {
        name: 'Pizzas',
        items: [
          { name: 'Margherita', description: 'San Marzano, fior di latte, basil', price: 1700, popular: true },
          { name: 'Pepperoni', price: 1900 },
          { name: 'White Pie', description: 'Ricotta, garlic, oregano', price: 1800 },
        ],
      },
      { name: 'Salads', items: [{ name: 'Caesar', price: 1000 }, { name: 'Arugula & Parm', price: 1100 }] },
      { name: 'Drinks', items: [{ name: 'Italian Soda', price: 400 }] },
    ],
  },
  FOOD_TRUCK: {
    menu: 'Truck Menu',
    groups: [
      {
        name: 'Tacos',
        items: [
          { name: 'Al Pastor', price: 450, popular: true },
          { name: 'Carne Asada', price: 475 },
          { name: 'Roasted Mushroom', price: 425 },
        ],
      },
      { name: 'Sides', items: [{ name: 'Chips & Salsa', price: 500 }, { name: 'Elote', price: 550 }] },
    ],
  },
  FINE_DINING: {
    menu: 'Tasting',
    groups: [
      {
        name: 'First Course',
        items: [
          { name: 'Oyster Mignonette', price: 2200 },
          { name: 'Beet & Chèvre', price: 1900 },
        ],
      },
      {
        name: 'Main Course',
        items: [
          { name: 'Dry-Aged Duck', price: 5200, popular: true },
          { name: 'Turbot, Beurre Blanc', price: 4800 },
        ],
      },
      { name: 'Cheese & Dessert', items: [{ name: 'Cheese Selection', price: 2400 }] },
    ],
  },
  RETAIL: {
    menu: 'Retail',
    groups: [
      {
        name: 'Packaged Goods',
        items: [
          { name: 'House Coffee Beans (12oz)', price: 1800, popular: true },
          { name: 'Olive Oil', price: 2400 },
        ],
      },
      { name: 'Merchandise', items: [{ name: 'Logo Tote', price: 2000 }, { name: 'Ceramic Mug', price: 1600 }] },
    ],
  },
};

/**
 * Gives a brand-new location a usable starting configuration: tax rate, dining
 * options, floor plan, modifier groups and a menu matched to its service model.
 * Called on signup so the dashboard is never empty on first login.
 */
export async function seedStarterRestaurant(
  tx: Tx,
  restaurantId: string,
  serviceModel: ServiceModel,
) {
  const taxRate = await tx.taxRate.create({
    data: { restaurantId, name: 'Sales Tax', ratePercent: 8.25, isDefault: true },
  });

  await tx.diningOption.createMany({
    data: [
      { restaurantId, name: 'Dine In', orderType: 'DINE_IN', isDefault: true },
      { restaurantId, name: 'Takeout', orderType: 'TAKEOUT' },
      { restaurantId, name: 'Delivery', orderType: 'DELIVERY' },
    ],
  });

  await tx.businessHour.createMany({
    data: Array.from({ length: 7 }, (_, day) => ({
      restaurantId,
      dayOfWeek: day,
      opensAt: '11:00',
      closesAt: day === 5 || day === 6 ? '23:00' : '22:00',
      isClosed: day === 1,
    })),
  });

  await tx.discount.createMany({
    data: [
      { restaurantId, name: 'Employee Meal', type: 'PERCENT', scope: 'CHECK', amount: 50, requiresManager: true },
      { restaurantId, name: 'Comp Item', type: 'PERCENT', scope: 'ITEM', amount: 100, requiresManager: true },
      { restaurantId, name: '$5 Off', code: 'SAVE5', type: 'FIXED_AMOUNT', scope: 'CHECK', amount: 500 },
    ],
  });

  await tx.serviceCharge.create({
    data: { restaurantId, name: 'Large Party Gratuity', percent: 20, isGratuity: true, isActive: false },
  });

  const mainDining = await tx.section.create({
    data: { restaurantId, name: 'Main Dining', position: 0 },
  });
  const barSection = await tx.section.create({
    data: { restaurantId, name: 'Bar', position: 1 },
  });

  await tx.restaurantTable.createMany({
    data: [
      ...Array.from({ length: 8 }, (_, i) => ({
        restaurantId,
        sectionId: mainDining.id,
        name: `${i + 1}`,
        seats: i % 3 === 0 ? 6 : 4,
        posX: (i % 4) * 140 + 40,
        posY: Math.floor(i / 4) * 140 + 40,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        restaurantId,
        sectionId: barSection.id,
        name: `B${i + 1}`,
        seats: 2,
        shape: 'circle',
        posX: i * 110 + 40,
        posY: 40,
      })),
    ],
  });

  const temperature = await tx.modifierGroup.create({
    data: { restaurantId, name: 'Temperature', minSelections: 1, maxSelections: 1, isRequired: true },
  });
  await tx.modifier.createMany({
    data: ['Rare', 'Medium Rare', 'Medium', 'Medium Well', 'Well Done'].map((name, i) => ({
      modifierGroupId: temperature.id,
      name,
      position: i,
      isDefault: name === 'Medium',
    })),
  });

  const addOns = await tx.modifierGroup.create({
    data: { restaurantId, name: 'Add-ons', minSelections: 0, maxSelections: 5 },
  });
  await tx.modifier.createMany({
    data: [
      { modifierGroupId: addOns.id, name: 'Extra Cheese', priceCents: 150, position: 0 },
      { modifierGroupId: addOns.id, name: 'Avocado', priceCents: 250, position: 1 },
      { modifierGroupId: addOns.id, name: 'Bacon', priceCents: 300, position: 2 },
      { modifierGroupId: addOns.id, name: 'Fried Egg', priceCents: 200, position: 3 },
    ],
  });

  const blueprint = STARTER_MENUS[serviceModel] ?? STARTER_MENUS.FULL_SERVICE;
  const menu = await tx.menu.create({
    data: { restaurantId, name: blueprint.menu, position: 0, availableFrom: '11:00', availableTo: '22:00' },
  });

  for (const [groupIndex, group] of blueprint.groups.entries()) {
    const menuGroup = await tx.menuGroup.create({
      data: { menuId: menu.id, name: group.name, position: groupIndex },
    });

    for (const [itemIndex, item] of group.items.entries()) {
      const created = await tx.menuItem.create({
        data: {
          menuGroupId: menuGroup.id,
          name: item.name,
          description: item.description,
          priceCents: item.price,
          costCents: Math.round(item.price * 0.3),
          position: itemIndex,
          popular: item.popular ?? false,
          taxRateId: taxRate.id,
        },
      });

      if (group.name === 'Entrées' || group.name === 'Sandwiches' || group.name === 'Main Course') {
        await tx.menuItemModifierGroup.create({
          data: { menuItemId: created.id, modifierGroupId: addOns.id, position: 0 },
        });
      }
      if (item.name.includes('Short Rib') || item.name.includes('Cheeseburger') || item.name.includes('Duck')) {
        await tx.menuItemModifierGroup.create({
          data: { menuItemId: created.id, modifierGroupId: temperature.id, position: 1 },
        });
      }
    }
  }

  await tx.device.createMany({
    data: [
      { restaurantId, name: 'Front Terminal', type: 'TERMINAL', status: 'NEEDS_SETUP' },
      { restaurantId, name: 'Kitchen Display', type: 'KDS', status: 'NEEDS_SETUP' },
    ],
  });

  return { menuId: menu.id, taxRateId: taxRate.id };
}
