import { THE_FORGE, TRITANIUM } from '../../support/market';
import { When } from '../../support/steps';

When(
  'the client requests the sell orders for Tritanium in The Forge',
  async function () {
    this.result = await this.client.market.getMarketOrders(THE_FORGE, {
      typeId: TRITANIUM,
      orderType: 'sell',
    });
  },
);
