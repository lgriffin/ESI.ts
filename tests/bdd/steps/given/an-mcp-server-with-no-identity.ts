import { connectMcp } from '../../support/mcp';
import { Given } from '../../support/steps';

Given('an MCP server with no identity', async function () {
  await connectMcp(this);
});
