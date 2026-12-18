/**
 * Cursor-based Pagination Handler for ESI API calls.
 *
 * New ESI routes (starting with Corporation Projects) use opaque
 * before/after cursor tokens instead of page numbers.
 *
 * Response headers:
 *   x-cursor-before  – token to fetch data preceding the current batch
 *   x-cursor-after   – token to fetch data following the current batch
 *
 * Query parameters:
 *   before=<token>    – crawl backwards
 *   after=<token>     – crawl forwards
 *
 * An empty result array signals the beginning/end of the dataset.
 */

import { ApiClient } from '../ApiClient';
import { EsiError, EsiPaginationError } from '../util/error';
import { logInfo, logWarn, logError } from '../logger/clientLog';
import { fetchOnePage } from '../requestPipeline/fetchExecution';
import { incompleteWalk } from './incompleteWalk';
import { MAX_PAGES } from './pageLimit';
import type { PageRequest } from './PaginationHandler';
import {
  resolveCache,
  resolveRateLimiter,
  resolveCircuitBreaker,
  resolveRetryStrategy,
} from '../requestPipeline/dependencies';

export interface CursorTokens {
  before: string | null;
  after: string | null;
}

export interface CursorPage<T = unknown> {
  data: T[];
  cursors: CursorTokens;
}

export type CursorPageFetcher = (
  endpoint: string,
  cursor?: { before?: string; after?: string },
) => Promise<CursorPage>;

export interface CursorPaginationOptions {
  maxPages?: number;
}

export class CursorPaginationHandler {
  private static readonly DEFAULT_OPTIONS: Required<CursorPaginationOptions> = {
    maxPages: MAX_PAGES,
  };

  /**
   * Fetch a single cursor page, returning data + cursor tokens.
   *
   * When no `pageFetch` callback is provided, the request is routed
   * through the standard request pipeline (rate limiter, circuit
   * breaker, timeout, middleware) instead of a raw `fetch()`.
   */
  static async fetchPage(
    client: ApiClient,
    endpoint: string,
    method: string,
    requiresAuth: boolean,
    cursor?: { before?: string; after?: string },
    body?: unknown,
    pageFetch?: CursorPageFetcher,
  ): Promise<CursorPage> {
    if (pageFetch) {
      logInfo(client, `Cursor fetch via callback: ${endpoint}`, { method });
      return pageFetch(endpoint, cursor);
    }

    const endpointWithCursor = this.buildEndpointWithCursor(endpoint, cursor);

    logInfo(client, `Cursor fetch via pipeline: ${endpointWithCursor}`, {
      method,
    });

    const { data, parsed } = await fetchOnePage(
      client,
      {
        endpoint: endpointWithCursor,
        method,
        body,
        requiresAuth,
        useETag: false,
      },
      { resolveCache, resolveRateLimiter, resolveCircuitBreaker },
    );

    const cursors: CursorTokens = {
      before: parsed.cursorBefore,
      after: parsed.cursorAfter,
    };

    let dataArray: unknown[];
    if (Array.isArray(data)) {
      dataArray = data as unknown[];
    } else if (data !== null) {
      // fetchOnePage's data is response.json(): any JSON value, never
      // undefined (an empty body throws JSON_PARSE_ERROR instead).
      dataArray = [data];
    } else {
      dataArray = [];
    }

    return { data: dataArray, cursors };
  }

  /**
   * Auto-fetch all pages by following `after` tokens until an empty
   * response, or a page without an `after` token, is received. Combines the
   * caller-supplied first page data with all subsequent pages. After three
   * consecutive failed pages it throws rather than return a partial dataset
   * (DES-08). Reaching `maxPages` with an `after` token still set follows the
   * client's `incompletePages` mode: `truncate` (the default) returns the
   * pages fetched with a warning, `throw` rejects with an EsiPaginationError
   * whose reason is `cursor-cap`.
   */
  static async fetchAll(
    client: ApiClient,
    request: Omit<PageRequest, 'templatePath'>,
    firstPageData: unknown[],
    firstCursors: CursorTokens,
    options: CursorPaginationOptions = {},
    pageFetch?: CursorPageFetcher,
  ): Promise<unknown[]> {
    const { endpoint, method, requiresAuth, body } = request;
    const opts = { ...this.DEFAULT_OPTIONS, ...options };
    const rateLimiter = client.getRateLimiter();
    const allData: unknown[] = [...firstPageData];

    let afterToken = firstCursors.after;
    let pageCount = 1;
    let consecutiveFailures = 0;

    while (afterToken && pageCount < opts.maxPages) {
      try {
        if (rateLimiter) await rateLimiter.checkRateLimit();

        const page = await this.fetchPageWithRetry(
          client,
          endpoint,
          method,
          requiresAuth,
          { after: afterToken },
          body,
          pageFetch,
        );

        consecutiveFailures = 0;
        pageCount++;

        if (page.data.length === 0) {
          logInfo(
            client,
            'Cursor pagination: empty page received, dataset complete.',
            { pages: pageCount },
          );
          afterToken = null;
          break;
        }

        allData.push(...page.data);
        afterToken = page.cursors.after;

        logInfo(
          client,
          `Cursor page ${pageCount} fetched (${page.data.length} items)`,
          {
            page: pageCount,
            items: page.data.length,
          },
        );
      } catch (error) {
        consecutiveFailures++;
        logError(
          client,
          `Cursor page fetch failed: ${error instanceof Error ? error.message : String(error)}`,
          { page: pageCount },
        );

        if (consecutiveFailures >= 3) {
          logWarn(
            client,
            `${consecutiveFailures} consecutive failures. Stopping cursor pagination.`,
            { consecutiveFailures },
          );
          throw incomplete(endpoint, error, pageCount, allData);
        }
      }
    }

    // The page limit reached with an after cursor in hand: a short list.
    // Throws under `incompletePages: 'throw'`; otherwise warns and returns
    // what it has, as before the option existed.
    if (afterToken) {
      incompleteWalk(client, endpoint, {
        reason: 'cursor-cap',
        endpoint,
        fetchedPages: pageCount,
        partial: allData,
      });
    }

    logInfo(
      client,
      `Cursor pagination complete. ${allData.length} total items from ${pageCount} pages.`,
      { totalItems: allData.length, pages: pageCount },
    );
    return allData;
  }

  /**
   * Fetch a single cursor page with retry logic.
   *
   * Delegates to the configured `IRetryStrategy` (exponential backoff
   * with jitter) instead of implementing a custom retry loop.
   */
  private static async fetchPageWithRetry(
    client: ApiClient,
    endpoint: string,
    method: string,
    requiresAuth: boolean,
    cursor: { before?: string; after?: string },
    body: unknown,
    pageFetch?: CursorPageFetcher,
  ): Promise<CursorPage> {
    const retryStrategy = resolveRetryStrategy(client);

    return retryStrategy.execute(
      () =>
        this.fetchPage(
          client,
          endpoint,
          method,
          requiresAuth,
          cursor,
          body,
          pageFetch,
        ),
      {
        client,
        endpoint,
        method,
        requiresAuth,
        refreshToken: client.hasTokenProvider()
          ? () => client.refreshToken().then(() => {})
          : undefined,
      },
    );
  }

  /**
   * Extract cursor tokens from response headers.
   */
  static extractCursors(headers: Headers): CursorTokens {
    const get = (name: string) => headers.get(name) || null;
    return {
      before: get('x-cursor-before'),
      after: get('x-cursor-after'),
    };
  }

  /**
   * Build an endpoint path with cursor query parameters appended.
   */
  private static buildEndpointWithCursor(
    endpoint: string,
    cursor?: { before?: string; after?: string },
  ): string {
    if (!cursor) return endpoint;

    const parts: string[] = [];
    if (cursor.before)
      parts.push(`before=${encodeURIComponent(cursor.before)}`);
    if (cursor.after) parts.push(`after=${encodeURIComponent(cursor.after)}`);

    if (parts.length > 0) {
      const separator = endpoint.includes('?') ? '&' : '?';
      return endpoint + separator + parts.join('&');
    }
    return endpoint;
  }
}

/**
 * The error a cursor walk that stops part way rejects with: the last
 * page's own error when it is an ESI or circuit error, otherwise
 * PAGINATION_INCOMPLETE with reason `fetch-failed` and the items fetched so
 * far. Mirrors the offset path in requestPipeline/paginationOrchestration.ts.
 */
function incomplete(
  endpoint: string,
  error: unknown,
  fetchedPages: number,
  partial: unknown[],
): unknown {
  if (error instanceof EsiError) {
    return error;
  }
  return new EsiPaginationError(endpoint, error, {
    reason: 'fetch-failed',
    endpoint,
    fetchedPages,
    partial,
  });
}
