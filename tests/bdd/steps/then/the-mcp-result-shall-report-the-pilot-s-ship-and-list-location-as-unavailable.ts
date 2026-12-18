import { Then } from '../../support/steps';

Then(
  "the MCP result shall report the pilot's ship and list location as unavailable",
  function () {
    const result = this.result.structuredContent;
    expect(this.result.isError).toBeFalsy();
    expect(result.ship.ship_type_id).toBe(587);
    expect(result.online.online).toBe(true);
    expect(result).not.toHaveProperty('location');
    expect(Object.keys(result.unavailable)).toEqual(['location']);
  },
);
