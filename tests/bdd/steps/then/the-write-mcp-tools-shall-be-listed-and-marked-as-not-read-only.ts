import { TOOL_NAMES } from '../../support/mcp';
import { Then } from '../../support/steps';

Then(
  'the write MCP tools shall be listed and marked as not read-only',
  function () {
    for (const name of TOOL_NAMES.write) {
      const tool = this.result.find((t: { name: string }) => t.name === name);
      expect(tool).toBeDefined();
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.annotations.destructiveHint).toBe(false);
    }
  },
);
