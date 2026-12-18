import { EsiConfigurationError } from '../../../../src/errors';
import { Then } from '../../support/steps';

Then(
  'building the MCP server shall fail with a configuration error mentioning {string}',
  function (words: string) {
    expect(this.error).toBeInstanceOf(EsiConfigurationError);
    expect((this.error as Error).message).toContain(words);
  },
);
