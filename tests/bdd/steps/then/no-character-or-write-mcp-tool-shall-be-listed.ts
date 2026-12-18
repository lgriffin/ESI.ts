import { TOOL_NAMES } from '../../support/mcp';
import { Then } from '../../support/steps';

Then('no character or write MCP tool shall be listed', function () {
  const names: string[] = this.result.map(
    (tool: { name: string }) => tool.name,
  );
  for (const name of [...TOOL_NAMES.character, ...TOOL_NAMES.write]) {
    expect(names).not.toContain(name);
  }
});
