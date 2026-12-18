import { esiPath } from '../../support/mcp';
import { queueError } from '../../support/transport';
import { Given } from '../../support/steps';

Given('ESI does not know type {int}', function (typeId: number) {
  queueError(404, 'Type not found', {
    match: esiPath(`/universe/types/${typeId}`),
  });
});
