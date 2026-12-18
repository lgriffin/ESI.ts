import { PILOT_ID, PILOT_TOKEN, esiPath } from '../../support/mcp';
import { queueError } from '../../support/transport';
import { Given } from '../../support/steps';

Given(
  "ESI answers the pilot's skills request with a 400 quoting the token",
  function () {
    queueError(400, `Malformed token: Bearer ${PILOT_TOKEN}`, {
      match: esiPath(`/characters/${PILOT_ID}/skills`),
    });
  },
);
