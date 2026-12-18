import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent searches the endpoints for {string}',
  async function (query: string) {
    await callTool(this, 'esi_find_endpoint', { query });
  },
);
