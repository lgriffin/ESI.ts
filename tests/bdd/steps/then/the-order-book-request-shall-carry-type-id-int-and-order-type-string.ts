import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then(
  'the order book request shall carry type_id {int} and order_type {string}',
  function (typeId: number, orderType: string) {
    const { searchParams } = lastRequest().url;
    expect(searchParams.get('type_id')).toBe(String(typeId));
    expect(searchParams.get('order_type')).toBe(orderType);
  },
);
