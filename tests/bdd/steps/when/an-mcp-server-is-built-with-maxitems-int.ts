import { connectMcp } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'an MCP server is built with maxItems {int}',
  async function (maxItems: number) {
    this.error = await connectMcp(this, { maxItems }).then(
      () => undefined,
      (error: unknown) => error,
    );
  },
);
