import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then('the last ESI request shall carry no Authorization header', function () {
  expect(this.result.isError).toBeFalsy();
  expect(lastRequest().headers).not.toHaveProperty('authorization');
});
