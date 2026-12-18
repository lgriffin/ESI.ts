import { THE_FORGE, marketPaths } from '../../support/market';
import { queueResponse } from '../../support/transport';
import { Given } from '../../support/steps';

Given('Tritanium has three days of history in The Forge', function () {
  const day = (date: string, average: number) => ({
    date,
    average,
    highest: average + 0.1,
    lowest: average - 0.1,
    order_count: 100,
    volume: 1_000_000,
  });
  queueResponse({
    match: marketPaths.history(THE_FORGE),
    body: [
      day('2026-12-15', 4.1),
      day('2026-12-16', 4.2),
      day('2026-12-17', 4.3),
    ],
  });
});
