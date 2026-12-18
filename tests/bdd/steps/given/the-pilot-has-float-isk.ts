import { PILOT_ID, esiPath } from '../../support/mcp';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given('the pilot has {float} ISK', function (balance: number) {
  queueResponse({
    match: esiPath(`/characters/${PILOT_ID}/wallet`),
    body: balance,
  });
});
