import { THE_FORGE, marketPaths } from '../../support/market';
import { lastRequest } from '../../support/transport';
import { Then } from '../../support/steps';

Then(
  'ESI shall have been asked for the history of type_id {int} in The Forge',
  function (typeId: number) {
    const { url } = lastRequest();
    expect(url.pathname).toContain(marketPaths.history(THE_FORGE));
    expect(url.searchParams.get('type_id')).toBe(String(typeId));
  },
);
