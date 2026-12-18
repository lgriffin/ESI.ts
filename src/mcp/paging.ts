/**
 * Paging for tool results.
 *
 * An MCP tool result lands in an agent's context window whole, and ESI lists
 * run long: the market price list has about 15,000 entries, a trade hub's
 * order book hundreds of thousands. Every tool that returns a list returns
 * one page of it, at most `maxItems` long, with the total and the offset of
 * the next page, so the agent decides whether to read on.
 */
import { z } from 'zod';

/** The arguments every list tool takes. */
export const pageArguments = {
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe(
      'Index of the first item to return. Use the nextOffset of the previous page to read on.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'How many items to return. Capped at the server maximum, which is also the default.',
    ),
};

/** Where a page sits in the whole list. */
export interface PageInfo {
  /** Items in the whole list, after any filter the tool applied. */
  readonly total: number;
  /** Index of the first item on this page. */
  readonly offset: number;
  /** Items on this page. */
  readonly returned: number;
  /** Offset of the next page; absent on the last one. */
  readonly nextOffset?: number;
}

/** One page of a list, and where it sits. */
export interface Page<T> {
  readonly items: T[];
  readonly page: PageInfo;
}

/**
 * Cuts one page out of `items`. The page holds at most `limit` items, and
 * never more than `maxItems` whatever `limit` asks for.
 */
export function pageOf<T>(
  items: readonly T[],
  request: {
    readonly offset?: number | undefined;
    readonly limit?: number | undefined;
  },
  maxItems: number,
): Page<T> {
  const offset = request.offset ?? 0;
  const size = Math.min(request.limit ?? maxItems, maxItems);
  const slice = items.slice(offset, offset + size);
  const end = offset + slice.length;
  return {
    items: slice,
    page: {
      total: items.length,
      offset,
      returned: slice.length,
      ...(end < items.length ? { nextOffset: end } : {}),
    },
  };
}
