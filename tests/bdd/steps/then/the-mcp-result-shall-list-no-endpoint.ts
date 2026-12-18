import { Then } from '../../support/steps';

Then('the MCP result shall list no endpoint', function () {
  const { endpoints, page } = this.result.structuredContent;
  expect(endpoints).toEqual([]);
  expect(page.total).toBe(0);
});
