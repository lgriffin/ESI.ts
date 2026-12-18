import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} for the corporation',
  async function (name: string) {
    await callTool(this, name, { owner: 'corporation' });
  },
);
