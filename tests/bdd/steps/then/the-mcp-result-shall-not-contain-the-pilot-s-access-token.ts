import { PILOT_TOKEN, textOf } from '../../support/mcp';
import { Then } from '../../support/steps';

Then("the MCP result shall not contain the pilot's access token", function () {
  expect(this.result.isError).toBe(true);
  expect(textOf(this.result)).toContain('[redacted]');
  expect(JSON.stringify(this.result)).not.toContain(PILOT_TOKEN);
});
