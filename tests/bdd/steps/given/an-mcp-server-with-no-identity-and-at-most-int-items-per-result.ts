import { connectMcp } from '../../support/mcp';
import { Given } from '../../support/steps';

Given(
  'an MCP server with no identity and at most {int} items per result',
  async function (maxItems: number) {
    await connectMcp(this, { maxItems });
  },
);
