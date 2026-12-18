import { Then } from '../../support/steps';

Then(
  'the {string} tool shall require integer arguments regionId and typeId',
  function (name: string) {
    const tool = this.result.find((t: { name: string }) => t.name === name);
    expect(tool.inputSchema.required).toEqual(
      expect.arrayContaining(['regionId', 'typeId']),
    );
    expect(tool.inputSchema.properties.regionId.type).toBe('integer');
    expect(tool.inputSchema.properties.typeId.type).toBe('integer');
    expect(tool.inputSchema.properties.side.enum).toEqual([
      'buy',
      'sell',
      'all',
    ]);
  },
);
