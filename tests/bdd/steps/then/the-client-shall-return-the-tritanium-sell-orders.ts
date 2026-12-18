import { marketFixtures } from '../../support/market';
import { Then } from '../../support/steps';

Then('the client shall return the Tritanium sell orders', function () {
  expect(this.result).toEqual(marketFixtures.tritaniumSellOrders());
});
