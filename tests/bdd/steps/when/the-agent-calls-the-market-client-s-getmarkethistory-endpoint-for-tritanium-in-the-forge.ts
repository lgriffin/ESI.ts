import { THE_FORGE, TRITANIUM } from '../../support/market';
import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  "the agent calls the market client's getMarketHistory endpoint for Tritanium in The Forge",
  async function () {
    await callTool(this, 'esi_call_endpoint', {
      client: 'market',
      endpoint: 'getMarketHistory',
      arguments: { regionId: THE_FORGE, typeId: TRITANIUM },
    });
  },
);
