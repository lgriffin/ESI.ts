import { textOf } from '../../support/mcp';
import { Then } from '../../support/steps';

Then(
  'the MCP result shall be an error of kind {string} with status {int} that is retryable',
  function (kind: string, status: number) {
    expect(this.result.isError).toBe(true);
    expect(this.result.structuredContent.error).toEqual(
      expect.objectContaining({ kind, status, retryable: true }),
    );
    expect(textOf(this.result)).toContain('Trying again later may succeed.');
  },
);
