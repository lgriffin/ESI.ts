import { THE_FORGE, marketPaths } from '../../support/market';
import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then(
  'ESI shall have been asked for type_id {int} and order_type {string} in The Forge',
  function (typeId: number, orderType: string) {
    const { url } = lastRequest();
    expect(url.pathname).toContain(marketPaths.orders(THE_FORGE));
    expect(url.searchParams.get('type_id')).toBe(String(typeId));
    expect(url.searchParams.get('order_type')).toBe(orderType);
  },
);
