import { PILOT_ID, PILOT_TOKEN } from '../../support/mcp';
import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then(
  "the last ESI request shall carry the pilot's bearer token for the pilot's wallet",
  function () {
    const request = lastRequest();
    expect(request.url.pathname).toMatch(
      new RegExp(`/characters/${PILOT_ID}/wallet/?$`),
    );
    expect(request.headers['authorization']).toBe(`Bearer ${PILOT_TOKEN}`);
  },
);
