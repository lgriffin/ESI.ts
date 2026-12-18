import { TOOL_NAMES } from '../../support/mcp';
import { Then } from '../../support/steps';

Then('the MCP tool list shall be exactly the public tools', function () {
  expect(this.result.map((tool: { name: string }) => tool.name)).toEqual([
    ...TOOL_NAMES.public,
  ]);
});
