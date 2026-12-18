import { TestDataFactory } from '../../../../src/testing/TestDataFactory';
import { PILOT_CORPORATION_ID, PILOT_ID, esiPath } from '../../support/mcp';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given(
  'the pilot belongs to its corporation with two wallet divisions',
  function () {
    queueResponse({
      match: esiPath(`/characters/${PILOT_ID}`),
      body: TestDataFactory.createCharacterInfo({
        corporation_id: PILOT_CORPORATION_ID,
      }),
    });
    queueResponse({
      match: esiPath(`/corporations/${PILOT_CORPORATION_ID}/wallets`),
      body: [
        { division: 1, balance: 1_000_000 },
        { division: 2, balance: 250_000 },
      ],
    });
  },
);
