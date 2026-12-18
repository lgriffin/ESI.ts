import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} with no arguments',
  async function (name: string) {
    await callTool(this, name);
  },
);
