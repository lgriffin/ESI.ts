import { Then } from '../../support/steps';

Then(
  'the MCP result shall hold {int} prices of {int} with the next page at offset {int}',
  function (returned: number, total: number, nextOffset: number) {
    const { prices, page } = this.result.structuredContent;
    expect(prices).toHaveLength(returned);
    expect(page).toEqual({
      total,
      offset: page.offset,
      returned,
      nextOffset,
    });
    expect(page.offset + returned).toBe(nextOffset);
  },
);
