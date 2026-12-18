import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} with offset {int}',
  async function (name: string, offset: number) {
    await callTool(this, name, { offset });
  },
);
