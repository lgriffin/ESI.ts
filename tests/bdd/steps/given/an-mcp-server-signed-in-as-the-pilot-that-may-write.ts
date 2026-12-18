import { connectMcp, pilotIdentity } from '../../support/mcp';
import { Given } from '../../support/steps';

Given('an MCP server signed in as the pilot that may write', async function () {
  await connectMcp(this, { identity: pilotIdentity(), allowWrites: true });
});
