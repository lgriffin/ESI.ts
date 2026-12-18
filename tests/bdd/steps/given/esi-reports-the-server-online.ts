import { esiPath } from '../../support/mcp';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given('ESI reports the server online', function () {
  queueResponse({
    match: esiPath('/status'),
    body: {
      players: 21000,
      server_version: '3000000',
      start_time: '2026-12-18T11:00:00Z',
      vip: false,
    },
  });
});
