import { connectMcp } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'an MCP server is built with allowWrites and no identity',
  async function () {
    this.error = await connectMcp(this, { allowWrites: true }).then(
      () => undefined,
      (error: unknown) => error,
    );
  },
);
