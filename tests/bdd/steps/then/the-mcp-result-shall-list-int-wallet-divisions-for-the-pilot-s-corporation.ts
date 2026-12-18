import { PILOT_CORPORATION_ID } from '../../support/mcp';
import { Then } from '../../support/steps';

Then(
  "the MCP result shall list {int} wallet divisions for the pilot's corporation",
  function (count: number) {
    const { owner, ownerId, divisions } = this.result.structuredContent;
    expect({ owner, ownerId }).toEqual({
      owner: 'corporation',
      ownerId: PILOT_CORPORATION_ID,
    });
    expect(divisions).toHaveLength(count);
  },
);
