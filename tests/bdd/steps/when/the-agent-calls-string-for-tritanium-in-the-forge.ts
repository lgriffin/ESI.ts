import { THE_FORGE, TRITANIUM } from '../../support/market';
import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} for Tritanium in The Forge',
  async function (name: string) {
    await callTool(this, name, { regionId: THE_FORGE, typeId: TRITANIUM });
  },
);
