import { Then } from '../../support/steps';

Then(
  'the MCP result shall hold {int} prices of {int} and no next page',
  function (returned: number, total: number) {
    const { prices, page } = this.result.structuredContent;
    expect(prices).toHaveLength(returned);
    expect(prices[0].type_id).toBe(100 + page.offset);
    expect(page).toEqual({ total, offset: page.offset, returned });
  },
);
