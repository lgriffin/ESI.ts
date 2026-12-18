import { PILOT_ID } from '../../support/mcp';
import { Then } from '../../support/steps';

Then(
  'the MCP result shall report a balance of {float}',
  function (balance: number) {
    expect(this.result.structuredContent).toEqual({
      owner: 'character',
      ownerId: PILOT_ID,
      balance,
    });
  },
);
