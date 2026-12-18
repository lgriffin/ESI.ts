import { callTool } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'the agent calls {string} for type {int}',
  async function (name: string, typeId: number) {
    await callTool(this, name, { typeId });
  },
);
