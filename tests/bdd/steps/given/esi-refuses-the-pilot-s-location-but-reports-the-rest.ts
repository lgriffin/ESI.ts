import { TestDataFactory } from '../../../../src/testing/TestDataFactory';
import { PILOT_ID, esiPath } from '../../support/mcp';
import { queueError, queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given("ESI refuses the pilot's location but reports the rest", function () {
  queueResponse({
    match: esiPath(`/characters/${PILOT_ID}`),
    body: TestDataFactory.createCharacterInfo({ name: 'Pilot' }),
  });
  queueError(403, 'token not valid for scope', {
    match: esiPath(`/characters/${PILOT_ID}/location`),
  });
  queueResponse({
    match: esiPath(`/characters/${PILOT_ID}/ship`),
    body: {
      ship_item_id: 1000000016991,
      ship_name: 'Rifter',
      ship_type_id: 587,
    },
  });
  queueResponse({
    match: esiPath(`/characters/${PILOT_ID}/online`),
    body: { online: true },
  });
});
