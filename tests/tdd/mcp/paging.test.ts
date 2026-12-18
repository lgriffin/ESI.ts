import { pageOf } from '../../../src/mcp';

const items = [10, 11, 12, 13, 14];

describe('pageOf', () => {
  it('returns the first maxItems items and the next offset when no limit is asked', () => {
    expect(pageOf(items, {}, 2)).toEqual({
      items: [10, 11],
      page: { total: 5, offset: 0, returned: 2, nextOffset: 2 },
    });
  });

  it('holds a limit above maxItems to maxItems', () => {
    expect(pageOf(items, { limit: 4 }, 3).items).toEqual([10, 11, 12]);
  });

  it('takes a limit below maxItems', () => {
    expect(pageOf(items, { limit: 1 }, 3).items).toEqual([10]);
  });

  it('starts at the offset', () => {
    expect(pageOf(items, { offset: 2, limit: 2 }, 50)).toEqual({
      items: [12, 13],
      page: { total: 5, offset: 2, returned: 2, nextOffset: 4 },
    });
  });

  it('gives the last page no next offset', () => {
    expect(pageOf(items, { offset: 3 }, 50).page).toEqual({
      total: 5,
      offset: 3,
      returned: 2,
    });
  });

  it('answers an offset past the end with an empty page', () => {
    expect(pageOf(items, { offset: 9 }, 50)).toEqual({
      items: [],
      page: { total: 5, offset: 9, returned: 0 },
    });
  });

  it('pages an empty list', () => {
    expect(pageOf([], {}, 50).page).toEqual({
      total: 0,
      offset: 0,
      returned: 0,
    });
  });

  it('does not change the list it pages', () => {
    const list = [1, 2, 3];
    pageOf(list, { offset: 1, limit: 1 }, 50);
    expect(list).toEqual([1, 2, 3]);
  });
});
