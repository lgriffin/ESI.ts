import { esiPath } from '../../support/mcp';
import { RETRYABLE_ATTEMPTS, queueError } from '../../support/transport';
import { Given } from '../../support/steps';

Given(
  'ESI answers every server status request with {int}',
  function (status: number) {
    queueError(
      status,
      'The datasource tranquility is temporarily unavailable',
      {
        match: esiPath('/status'),
        times: RETRYABLE_ATTEMPTS,
      },
    );
  },
);
