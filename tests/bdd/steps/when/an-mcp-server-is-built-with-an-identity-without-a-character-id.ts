import { identityFromProvider } from '../../../../src/index';
import { connectMcp } from '../../support/mcp';
import { When } from '../../support/steps';

When(
  'an MCP server is built with an identity without a character ID',
  async function () {
    const identity = identityFromProvider(() => Promise.resolve('token'));
    this.error = await connectMcp(this, { identity }).then(
      () => undefined,
      (error: unknown) => error,
    );
  },
);
