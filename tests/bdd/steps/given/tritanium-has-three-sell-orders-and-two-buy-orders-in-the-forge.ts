import { TestDataFactory } from '../../../../src/testing/TestDataFactory';
import { THE_FORGE, TRITANIUM, marketPaths } from '../../support/market';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given(
  'Tritanium has three sell orders and two buy orders in The Forge',
  function () {
    const orders = [
      { order_id: 1, price: 4.5, is_buy_order: false },
      { order_id: 2, price: 3.8, is_buy_order: true },
      { order_id: 3, price: 4.1, is_buy_order: false },
      { order_id: 4, price: 3.9, is_buy_order: true },
      { order_id: 5, price: 4.2, is_buy_order: false },
    ].map((order) =>
      TestDataFactory.createMarketOrder({ ...order, type_id: TRITANIUM }),
    );
    queueResponse({ match: marketPaths.orders(THE_FORGE), body: orders });
  },
);
