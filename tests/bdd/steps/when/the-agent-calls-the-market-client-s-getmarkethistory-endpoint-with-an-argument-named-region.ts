import { THE_FORGE } from '../../support/market';
import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  "the agent calls the market client's getMarketHistory endpoint with an argument named region",
  async function () {
    await callTool(this, 'esi_call_endpoint', {
      client: 'market',
      endpoint: 'getMarketHistory',
      arguments: { region: THE_FORGE },
    });
  },
);
