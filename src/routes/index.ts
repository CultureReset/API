import { Router } from 'express';
import { authRouter } from '../modules/auth/auth.controller';
import { customerRouter } from '../modules/customers/customer.controller';
import { deviceRouter } from '../modules/devices/device.controller';
import { inventoryRouter } from '../modules/inventory/inventory.controller';
import { laborRouter } from '../modules/labor/labor.controller';
import { leadRouter } from '../modules/leads/lead.controller';
import { marketingRouter } from '../modules/marketing/marketing.controller';
import { menuRouter } from '../modules/menus/menu.controller';
import { orderRouter } from '../modules/orders/order.controller';
import { paymentRouter } from '../modules/payments/payment.controller';
import { reportRouter } from '../modules/reports/report.controller';
import { restaurantRouter } from '../modules/restaurants/restaurant.controller';
import { settingsRouter } from '../modules/settings/settings.controller';
import { storefrontRouter } from '../modules/storefront/storefront.controller';
import { tableRouter } from '../modules/tables/table.controller';
import { userRouter } from '../modules/users/user.controller';

export const apiRouter = Router();

apiRouter.get('/', (_req, res) => {
  res.json({
    name: 'Toast API',
    version: '1.0.0',
    docs: '/api/v1/docs',
    endpoints: [
      'POST   /auth/register',
      'POST   /auth/login',
      'POST   /auth/refresh',
      'GET    /auth/me',
      'GET    /restaurants',
      'GET    /menus',
      'GET    /orders',
      'POST   /orders',
      'POST   /payments',
      'GET    /reports/overview',
      'GET    /storefront/:slug',
    ],
  });
});

apiRouter.use('/auth', authRouter);
apiRouter.use('/restaurants', restaurantRouter);
apiRouter.use('/team', userRouter);
apiRouter.use('/menus', menuRouter);
apiRouter.use('/orders', orderRouter);
apiRouter.use('/payments', paymentRouter);
apiRouter.use('/customers', customerRouter);
apiRouter.use('/floor', tableRouter);
apiRouter.use('/labor', laborRouter);
apiRouter.use('/inventory', inventoryRouter);
apiRouter.use('/reports', reportRouter);
apiRouter.use('/settings', settingsRouter);
apiRouter.use('/marketing', marketingRouter);
apiRouter.use('/devices', deviceRouter);
apiRouter.use('/storefront', storefrontRouter);
apiRouter.use('/leads', leadRouter);
