import { mcpOf } from '../../support/mcp';
import { When } from '../../support/steps';

When('the agent lists the MCP tools', async function () {
  this.result = (await mcpOf(this).listTools()).tools;
});
