import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} with limit {int}',
  async function (name: string, limit: number) {
    await callTool(this, name, { limit });
  },
);
