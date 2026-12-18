import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then(
  'the order book request shall carry order_type {string} and no type_id',
  function (orderType: string) {
    const { searchParams } = lastRequest().url;
    expect(searchParams.get('order_type')).toBe(orderType);
    expect(searchParams.has('type_id')).toBe(false);
  },
);
