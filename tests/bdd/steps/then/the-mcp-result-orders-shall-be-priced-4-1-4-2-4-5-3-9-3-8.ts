import { Then } from '../../support/steps';

Then(
  'the MCP result orders shall be priced 4.1, 4.2, 4.5, 3.9, 3.8',
  function () {
    const prices = this.result.structuredContent.orders.map(
      (order: { price: number }) => order.price,
    );
    expect(prices).toEqual([4.1, 4.2, 4.5, 3.9, 3.8]);
  },
);
