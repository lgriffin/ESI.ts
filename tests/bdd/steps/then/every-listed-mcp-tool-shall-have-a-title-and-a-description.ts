import { Then } from '../../support/steps';

Then('every listed MCP tool shall have a title and a description', function () {
  for (const tool of this.result) {
    expect(tool.title).toEqual(expect.stringMatching(/\S/));
    expect(tool.description.length).toBeGreaterThan(40);
    for (const [name, property] of Object.entries<any>(
      tool.inputSchema.properties ?? {},
    )) {
      expect({ tool: tool.name, name, type: property.type }).toEqual({
        tool: tool.name,
        name,
        type: expect.any(String),
      });
      expect(property.description).toEqual(expect.stringMatching(/\S/));
    }
  }
});
