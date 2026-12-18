import { textOf } from '../../support/mcp';
import { Then } from '../../support/steps';

Then(
  'the MCP result shall be an error mentioning {string}',
  function (words: string) {
    expect(this.result.isError).toBe(true);
    expect(textOf(this.result)).toContain(words);
  },
);
