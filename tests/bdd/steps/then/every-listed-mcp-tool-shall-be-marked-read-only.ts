import { Then } from '../../support/steps';

Then('every listed MCP tool shall be marked read-only', function () {
  for (const tool of this.result) {
    expect({
      name: tool.name,
      readOnly: tool.annotations?.readOnlyHint,
    }).toEqual({
      name: tool.name,
      readOnly: true,
    });
  }
});
