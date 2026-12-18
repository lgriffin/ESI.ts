import { Then } from '../../support/steps';

Then(
  'the MCP result shall hold {int} history days of {int} with the next page at offset {int}',
  function (returned: number, total: number, nextOffset: number) {
    const { client, endpoint, items, page } = this.result.structuredContent;
    expect({ client, endpoint }).toEqual({
      client: 'market',
      endpoint: 'getMarketHistory',
    });
    expect(items).toHaveLength(returned);
    expect(items[0].date).toBe('2026-12-15');
    expect(page).toEqual({ total, offset: 0, returned, nextOffset });
  },
);
