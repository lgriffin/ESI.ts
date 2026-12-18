import { Then } from '../../support/steps';

Then(
  'the MCP result shall summarise a best sell of {float} and a best buy of {float}',
  function (bestSell: number, bestBuy: number) {
    expect(this.result.isError).toBeFalsy();
    expect(this.result.structuredContent.summary).toEqual({
      sellOrders: 3,
      buyOrders: 2,
      bestSell,
      bestBuy,
    });
  },
);
