import { TestDataFactory } from '../../../../src/testing/TestDataFactory';
import { marketPaths } from '../../support/market';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given('ESI lists {int} market prices', function (count: number) {
  const prices = Array.from({ length: count }, (_, index) =>
    TestDataFactory.createMarketPrice({ type_id: 100 + index }),
  );
  queueResponse({ match: marketPaths.prices, body: prices });
});
