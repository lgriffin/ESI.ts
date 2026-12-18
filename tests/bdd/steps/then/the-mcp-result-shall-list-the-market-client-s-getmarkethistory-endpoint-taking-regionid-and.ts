import { Then } from '../../support/steps';

Then(
  "the MCP result shall list the market client's getMarketHistory endpoint taking regionId and typeId",
  function () {
    const { endpoints } = this.result.structuredContent;
    expect(endpoints).toContainEqual(
      expect.objectContaining({
        client: 'market',
        endpoint: 'getMarketHistory',
        arguments: ['regionId', 'typeId'],
        requiresAuth: false,
      }),
    );
  },
);
