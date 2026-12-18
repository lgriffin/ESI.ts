import { defineFeature, loadFeature } from 'jest-cucumber';
import fetchMock from 'jest-fetch-mock';
import { makeJwt } from '../shared/sso-helpers';
import {
  CircuitBreaker,
  CircuitOpenError,
} from '../../../../src/core/circuitBreaker/CircuitBreaker';
import {
  RetryStrategy,
  RetryContext,
} from '../../../../src/core/RetryStrategy';
import { ApiClient } from '../../../../src/core/ApiClient';
import { configureApiClient } from '../../../../src/core/configureApiClient';
import { RateLimiter } from '../../../../src/core/rateLimiter/RateLimiter';
import {
  EsiConfigurationError,
  EsiError,
  EsiNetworkError,
  EsiPaginationError,
  EsiParseError,
  EsiTokenRefreshError,
  TimeoutError,
} from '../../../../src/core/util/error';
import { TokenRevokedError } from '../../../../src/auth/errors';
import type { EsiResult } from '../../../../src/types/common';
import { StatusClient } from '../../../../src/clients/StatusClient';
import { CursorPaginationHandler } from '../../../../src/core/pagination/CursorPaginationHandler';
import type { IncompletePagesMode } from '../../../../src/core/pagination/pageLimit';
import { recordingLogger, type RecordingLogger } from '../../support/logging';
import { EsiClient, EsiClientConfig } from '../../../../src/EsiClient';
import {
  SEAM_RETRY,
  createSeamClient,
  queueError,
  queueResponse,
  sentRequests,
  useHttpTransport,
} from '../../support/transport';

const feature = loadFeature('tests/bdd/features/core/0051-resilience.feature');

// ---------------------------------------------------------------------------
// Fixtures and client construction for the HTTP-driven Rules
// ---------------------------------------------------------------------------

const STATUS_PATH = 'status';
const NAMES_PATH = 'universe/names';
const DOGMA_ATTRIBUTES_PATH = 'dogma/attributes';
const ONLINE_CHARACTER_ID = 95465499;
const ONLINE_PATH = `characters/${ONLINE_CHARACTER_ID}/online`;
const CONTACTS_CHARACTER_ID = 95465499;
const CONTACTS_PATH = `characters/${CONTACTS_CHARACTER_ID}/contacts`;

const FIRST_PAYLOAD = {
  players: 20000,
  server_version: '2890156',
  start_time: '2026-09-16T11:00:00Z',
  vip: false,
};
const RETRY_PAYLOAD = { ...FIRST_PAYLOAD, players: 24000 };
/** Two contacts before the delete, one after. */
const contactsPayload = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    contact_id: 2000 + i,
    contact_type: 'character',
    standing: 5,
  }));

const ONLINE_PAYLOAD = {
  online: true,
  last_login: '2026-09-18T08:00:00Z',
  logins: 42,
};
const RESOLVED_NAMES = [
  { id: 95465499, name: 'CCP Bartender', category: 'character' },
];
const DOGMA_ATTRIBUTE_IDS = [2, 3, 4];
const HTML_ERROR_PAGE =
  '<html><head><title>Error</title></head><body>upstream failed</body></html>';

const NO_RETRIES = { maxRetries: 0 };

type Outcome = PromiseSettledResult<unknown>;

const settle = async (call: Promise<unknown>): Promise<Outcome> =>
  (await Promise.allSettled([call]))[0]!;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A seam client whose circuit breaker opens after `threshold` failures. */
function circuitClient(
  threshold: number,
  config: EsiClientConfig = {},
): EsiClient {
  return createSeamClient({
    enableCircuitBreaker: true,
    circuitBreakerConfig: {
      failureThreshold: threshold,
      resetTimeoutMs: 60_000,
    },
    retryConfig: NO_RETRIES,
    ...config,
  });
}

/**
 * The request pipeline without EsiClient's rate limiter: the same
 * configureApiClient wiring, with the rate limiter swapped for one in test
 * mode, so a 420 or 429 is retried without the 60-second group block.
 */
function statusClientWithTestModeRateLimiter(): StatusClient {
  const api = new ApiClient(
    'bdd-resilience',
    'https://esi.evetech.net',
    'bdd-access-token',
  );
  configureApiClient(api, { retryConfig: SEAM_RETRY, logLevel: 'error' });
  const limiter = new RateLimiter({ minDelayMs: 0 });
  limiter.setTestMode(true);
  api.setRateLimiter(limiter);
  return new StatusClient(api);
}

/**
 * A status client on the default pipeline with no retries, returned with its
 * live rate limiter so a scenario can read the group block a response set.
 */
function statusClientWithRateLimiter(): {
  statusClient: StatusClient;
  limiter: RateLimiter;
} {
  const api = new ApiClient(
    'bdd-resilience',
    'https://esi.evetech.net',
    'bdd-access-token',
  );
  configureApiClient(api, { retryConfig: NO_RETRIES, logLevel: 'error' });
  const limiter = new RateLimiter({ minDelayMs: 0 });
  api.setRateLimiter(limiter);
  return { statusClient: new StatusClient(api), limiter };
}

/** An HTTP date (whole seconds, as the header carries) `seconds` from now. */
const httpDateAhead = (seconds: number): string =>
  new Date(Math.ceil(Date.now() / 1000) * 1000 + seconds * 1000).toUTCString();

/** Every fetch the client made, whether or not the seam served it. */
const requestsSent = (): number => fetchMock.mock.calls.length;

/**
 * Hold the next request until the client aborts it, then reject with an
 * AbortError the way Node's fetch does. The seam's delayMs cannot stand in for
 * a timeout under Jest: jest-fetch-mock rejects an aborted request with a
 * DOMException from outside the test module realm, which the pipeline's
 * `instanceof Error` check does not recognise.
 */
function holdNextRequestUntilAborted(): void {
  fetchMock.mockImplementationOnce(
    (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const aborted = new Error('The operation was aborted.');
          aborted.name = 'AbortError';
          reject(aborted);
        });
      }),
  );
}

function expectEsiError(outcome: Outcome | undefined, status: number): void {
  expect(outcome?.status).toBe('rejected');
  const reason = (outcome as PromiseRejectedResult).reason as unknown;
  expect(reason).toBeInstanceOf(EsiError);
  expect((reason as EsiError).statusCode).toBe(status);
}

function expectCircuitOpen(outcome: Outcome | undefined): void {
  expect(outcome?.status).toBe('rejected');
  expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
    CircuitOpenError,
  );
}

function expectResolvedWith(outcome: Outcome | undefined, value: unknown) {
  expect(outcome?.status).toBe('fulfilled');
  expect((outcome as PromiseFulfilledResult<unknown>).value).toEqual(value);
}

function circuitState(client: EsiClient, path: string): string | undefined {
  return client.getCircuitBreakerStats()?.circuits[path]?.state;
}

// ---------------------------------------------------------------------------
// Fixtures for the incomplete-pagination Rules
// ---------------------------------------------------------------------------

const PAGED_REGION_ID = 10000002;
const ORDERS_PAGE_ONE = /orders\/\?order_type=all$/;

/** Order `index` of page `page`: unique ids, ascending in page order. */
const pagedOrder = (page: number, index: number) => ({
  order_id: 7000000000 + page * 100 + index,
  type_id: 34,
  location_id: 60003760,
  volume_total: 10,
  volume_remain: 5,
  min_volume: 1,
  price: 5.5,
  is_buy_order: false,
  system_id: 30000142,
  duration: 90,
  issued: '2026-09-01T00:00:00Z',
  range: 'region',
});

/**
 * The market orders of The Forge as `sizes.length` pages, page n holding
 * `sizes[n - 1]` orders. Page 1 reports `reported` pages (default: every
 * page queued). Each page matches its own `page=` value, so a page asked for
 * twice, or one past the queue, fails the strict transport.
 */
function queueMarketOrderPages(
  sizes: number[],
  reported: number = sizes.length,
): void {
  sizes.forEach((size, i) => {
    const page = i + 1;
    queueResponse({
      match: page === 1 ? ORDERS_PAGE_ONE : new RegExp(`[?&]page=${page}$`),
      headers: { 'x-pages': String(reported) },
      body: Array.from({ length: size }, (_, j) => pagedOrder(page, j)),
    });
  });
}

/**
 * `pages` pages of two orders each, page `empty` holding none. Only pages 1
 * to `empty` are queued: the walk stops at the empty page, so a request for a
 * later page finds no response and fails the scenario. Returns every page's
 * size.
 */
function queueMarketOrdersUpToEmptyPage(
  pages: number,
  empty: number,
): number[] {
  const sizes = Array.from({ length: pages }, (_, i) =>
    i + 1 === empty ? 0 : 2,
  );
  queueMarketOrderPages(sizes.slice(0, empty), pages);
  return sizes;
}

/** The orders of the pages whose sizes are given, in page order. */
const ordersOfPages = (sizes: number[], pages: number[]): unknown[] =>
  pages.flatMap((page) =>
    Array.from({ length: sizes[page - 1]! }, (_, j) => pagedOrder(page, j)),
  );

/** The one incompletePages warning the logger received, for `reason`. */
function expectIncompletePagesWarning(
  logger: RecordingLogger,
  reason: string,
): void {
  const warnings = logger.lines.filter((line) => line.level === 'warn');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]!.message).toContain("Set incompletePages: 'throw'");
  expect(warnings[0]!.context).toMatchObject({ reason });
}

type MarketOrderEntryPoint =
  'the eager method' | 'the fetch-all helper' | 'the stream helper';

/** Every market order of The Forge, through one collecting entry point. */
async function collectMarketOrders(
  client: EsiClient,
  entryPoint: MarketOrderEntryPoint,
): Promise<unknown[]> {
  switch (entryPoint) {
    case 'the eager method':
      return client.market.getMarketOrders(PAGED_REGION_ID);
    case 'the fetch-all helper':
      return client.market.fetchAllMarketOrders(PAGED_REGION_ID);
    case 'the stream helper': {
      const orders: unknown[] = [];
      for await (const page of client.market.streamMarketOrders(
        PAGED_REGION_ID,
      )) {
        orders.push(...page.data);
      }
      return orders;
    }
  }
}

function expectPaginationError(
  outcome: Outcome | undefined,
  reason: string,
): void {
  expect(outcome?.status).toBe('rejected');
  const error = (outcome as PromiseRejectedResult).reason as unknown;
  expect(error).toBeInstanceOf(EsiPaginationError);
  expect((error as EsiPaginationError).code).toBe('PAGINATION_INCOMPLETE');
  expect((error as EsiPaginationError).reason).toBe(reason);
}

function expectPaginationProgress(
  outcome: Outcome | undefined,
  expected: {
    fetchedPages: number;
    reportedPages: number | undefined;
    partial: unknown[];
  },
): void {
  const error = (outcome as PromiseRejectedResult).reason as EsiPaginationError;
  expect(error.fetchedPages).toBe(expected.fetchedPages);
  expect(error.reportedPages).toBe(expected.reportedPages);
  expect(error.partial).toEqual(expected.partial);
  expect(error.itemCount).toBe(expected.partial.length);
}

/** An ApiClient for the cursor handler: no retries, rate limiter in test mode. */
function cursorPaginationApiClient(
  incompletePages?: IncompletePagesMode,
): ApiClient {
  const api = new ApiClient(
    'bdd-resilience',
    'https://esi.evetech.net',
    'bdd-access-token',
  );
  configureApiClient(api, {
    retryConfig: NO_RETRIES,
    logLevel: 'error',
    incompletePages,
  });
  const limiter = new RateLimiter({ minDelayMs: 0 });
  limiter.setTestMode(true);
  api.setRateLimiter(limiter);
  return api;
}

const CURSOR_PROJECTS_PATH = 'corporations/98000001/projects';

/**
 * One cursor walk over the corporation projects: the pages it queues at the
 * seam (`x-cursor-after` header tokens) and the items it was served, in page
 * order, first page included.
 */
function projectWalk() {
  const queued: unknown[] = [];
  let firstPage: unknown[] = [];
  let pages = 1;
  return {
    queuePage(count: number, after: string | null): void {
      pages++;
      const body = Array.from({ length: count }, (_, i) => ({
        id: `project-${pages}-${i}`,
      }));
      queued.push(...body);
      queueResponse({
        match: CURSOR_PROJECTS_PATH,
        headers: after === null ? {} : { 'x-cursor-after': after },
        body,
      });
    },
    fetchAll(api: ApiClient, count: number, maxPages: number) {
      firstPage = Array.from({ length: count }, (_, i) => ({
        id: `project-1-${i}`,
      }));
      return CursorPaginationHandler.fetchAll(
        api,
        { endpoint: CURSOR_PROJECTS_PATH, method: 'GET', requiresAuth: true },
        firstPage,
        { before: null, after: 'cursor-1' },
        { maxPages },
      );
    },
    /** The first `count` items the walk was served, first page included. */
    served(count: number): unknown[] {
      return [...firstPage, ...queued].slice(0, count);
    },
  };
}

defineFeature(feature, (test) => {
  useHttpTransport();

  // ── Strategies exercised directly ──────────────────────────────────

  test('Third consecutive 503 opens a circuit with a threshold of three', ({
    given,
    when,
    then,
  }) => {
    let cb: CircuitBreaker;

    given('a client with circuit breaker enabled', () => {
      cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 30000 });
    });

    given('the endpoint fails with 503 errors', () => {
      // failures will be recorded in the when step
    });

    when('the client makes requests until the circuit opens', () => {
      cb.recordFailure('test/endpoint', 503);
      cb.recordFailure('test/endpoint', 503);
      cb.recordFailure('test/endpoint', 503);
    });

    then('the circuit breaker shall be in the open state', () => {
      expect(cb.getState('test/endpoint')).toBe('open');
      expect(() => cb.checkCircuit('test/endpoint')).toThrow(CircuitOpenError);
    });
  });

  test('Probe succeeding after the reset timeout closes the circuit', ({
    given,
    when,
    then,
  }) => {
    let cb: CircuitBreaker;

    given('a client with circuit breaker in open state', () => {
      cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 100 });
      cb.recordFailure('test/endpoint', 503);
      cb.recordFailure('test/endpoint', 503);
      expect(cb.getState('test/endpoint')).toBe('open');
    });

    when(
      'the cooldown period expires and a probe request succeeds',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        cb.checkCircuit('test/endpoint');
        cb.recordSuccess('test/endpoint');
      },
    );

    then('the circuit breaker shall transition to closed state', () => {
      expect(cb.getState('test/endpoint')).toBe('closed');
    });
  });

  test('Persistent 503 runs three attempts and rethrows the 503', ({
    given,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let caughtError: any;
    let callCount = 0;

    given('a client with retry configured for 2 attempts', () => {
      strategy = new RetryStrategy({
        maxRetries: 2,
        baseDelayMs: 1,
        maxDelayMs: 10,
      });
    });

    given('the endpoint always returns 503', () => {
      // operation is configured in the when step
    });

    when('the client makes a request', async () => {
      const operation = jest.fn().mockImplementation(() => {
        callCount++;
        return Promise.reject(
          new EsiError(503, 'Service Unavailable', 'test/endpoint'),
        );
      });
      const context: RetryContext = {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: false,
        retryOperation: jest.fn(),
      };
      try {
        await strategy.execute(operation, context);
      } catch (e) {
        caughtError = e;
      }
    });

    then('the client shall throw a 503 error after all retries', () => {
      expect(caughtError).toBeInstanceOf(EsiError);
      expect((caughtError as EsiError).statusCode).toBe(503);
      expect(callCount).toBe(3);
    });
  });

  test('Second attempt succeeds after a 503 on the first', ({
    given,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let result: any;

    given('a client with retry configured for 2 attempts', () => {
      strategy = new RetryStrategy({
        maxRetries: 2,
        baseDelayMs: 1,
        maxDelayMs: 10,
      });
    });

    given('the endpoint fails once then succeeds', () => {
      // configured in the when step
    });

    when('the client makes a request', async () => {
      const operation = jest
        .fn()
        .mockRejectedValueOnce(
          new EsiError(503, 'Service Unavailable', 'test/endpoint'),
        )
        .mockResolvedValueOnce({ data: 'success' });
      const context: RetryContext = {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: false,
        retryOperation: jest.fn(),
      };
      result = await strategy.execute(operation, context);
    });

    then('the client shall return the successful response', () => {
      expect(result).toEqual({ data: 'success' });
    });
  });

  test('401 on an authenticated endpoint is replayed after refreshing', ({
    given,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let result: any;

    given('a client with a token provider', () => {
      strategy = new RetryStrategy();
    });

    given('the endpoint returns 401 then succeeds after token refresh', () => {
      // configured in the when step
    });

    when('the client makes an authenticated request', async () => {
      const operation = jest
        .fn()
        .mockRejectedValueOnce(
          new EsiError(401, 'Unauthorized', 'test/endpoint'),
        )
        .mockResolvedValueOnce({ data: 'authed' });
      const refreshToken = jest.fn().mockResolvedValue(undefined);
      const context: RetryContext = {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: true,
        refreshToken,
      };
      result = await strategy.execute(operation, context);
    });

    then('the client shall return the response after token refresh', () => {
      expect(result).toEqual({ data: 'authed' });
    });
  });

  test('A strategy allowed no retries still replays a request after a refresh', ({
    given,
    and,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let operation: jest.Mock;
    let refreshToken: jest.Mock;
    let result: unknown;

    given(
      'a retry strategy allowed no retries, with a token refresh callback',
      () => {
        strategy = new RetryStrategy(NO_RETRIES);
        refreshToken = jest.fn().mockResolvedValue(undefined);
      },
    );

    and('the endpoint returns 401 then succeeds after token refresh', () => {
      operation = jest
        .fn()
        .mockRejectedValueOnce(
          new EsiError(401, 'Unauthorized', 'test/endpoint'),
        )
        .mockResolvedValueOnce({ data: 'authed' });
    });

    when('the client makes an authenticated request', async () => {
      result = await strategy.execute(operation, {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: true,
        refreshToken,
      });
    });

    then('the client shall return the response after token refresh', () => {
      expect(result).toEqual({ data: 'authed' });
    });

    and('the operation ran twice with one refresh between the attempts', () => {
      expect(operation).toHaveBeenCalledTimes(2);
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(refreshToken.mock.invocationCallOrder[0]).toBeGreaterThan(
        operation.mock.invocationCallOrder[0]!,
      );
      expect(refreshToken.mock.invocationCallOrder[0]).toBeLessThan(
        operation.mock.invocationCallOrder[1]!,
      );
    });
  });

  test('Rejecting refresh callback surfaces a token refresh failure', ({
    given,
    and,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let caughtError: any;
    const revoked = new TokenRevokedError('invalid_grant', 95465499);

    given('a client with a failing token provider', () => {
      strategy = new RetryStrategy();
    });

    given('the endpoint returns 401', () => {
      // configured in the when step
    });

    when('the client makes an authenticated request', async () => {
      const operation = jest
        .fn()
        .mockRejectedValue(new EsiError(401, 'Unauthorized', 'test/endpoint'));
      const refreshToken = jest.fn().mockRejectedValue(revoked);
      const context: RetryContext = {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: true,
        refreshToken,
        retryOperation: jest.fn(),
      };
      try {
        await strategy.execute(operation, context);
      } catch (e) {
        caughtError = e;
      }
    });

    then('the client shall throw a token refresh failed error', () => {
      expect(caughtError).toBeInstanceOf(EsiTokenRefreshError);
      expect((caughtError as EsiTokenRefreshError).code).toBe(
        'TOKEN_REFRESH_FAILED',
      );
      expect(caughtError.message).toContain('Token refresh failed');
    });

    and(
      "the error's cause is the TokenRevokedError the token provider threw",
      () => {
        expect((caughtError as EsiTokenRefreshError).cause).toBe(revoked);
      },
    );
  });

  test('404 is rethrown after a single attempt despite maxRetries of three', ({
    given,
    when,
    then,
  }) => {
    let strategy: RetryStrategy;
    let caughtError: any;
    let callCount = 0;

    given('a client with retry configured for 3 attempts', () => {
      strategy = new RetryStrategy({
        maxRetries: 3,
        baseDelayMs: 1,
      });
    });

    given('the endpoint returns 404', () => {
      // configured in the when step
    });

    when('the client makes a request', async () => {
      const operation = jest.fn().mockImplementation(() => {
        callCount++;
        return Promise.reject(new EsiError(404, 'Not Found', 'test/endpoint'));
      });
      const context: RetryContext = {
        endpoint: 'test/endpoint',
        method: 'GET',
        requiresAuth: false,
        retryOperation: jest.fn(),
      };
      try {
        await strategy.execute(operation, context);
      } catch (e) {
        caughtError = e;
      }
    });

    then('the client shall throw a 404 error without retrying', () => {
      expect(caughtError).toBeInstanceOf(EsiError);
      expect((caughtError as EsiError).statusCode).toBe(404);
      expect(callCount).toBe(1);
    });
  });

  // ── Typed errors reaching the caller, over HTTP ────────────────────

  test('429 response reaches the caller as an EsiError with status 429', ({
    given,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured for the status endpoint', () => {
      client = createSeamClient({ retryConfig: NO_RETRIES });
    });

    given('the server returns 429 Too Many Requests', () => {
      queueError(429, 'Too many errors', { match: STATUS_PATH });
    });

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client shall throw a 429 rate limit error', () => {
      expectEsiError(outcome, 429);
      expect(requestsSent()).toBe(1);
    });
  });

  test('HTTP <status> without a reason phrase is named in the error', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured for the status endpoint', () => {
      client = createSeamClient({ retryConfig: NO_RETRIES });
    });

    and(
      /^ESI answers the server status request with HTTP (\d+), no reason phrase and an HTML page$/,
      (status: string) => {
        queueResponse({
          status: Number(status),
          headers: { 'content-type': 'text/html' },
          body: HTML_ERROR_PAGE,
          match: STATUS_PATH,
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then(
      /^the client rejects with an EsiError carrying status (\d+) and the message "(.+)"$/,
      (status: string, message: string) => {
        expectEsiError(outcome, Number(status));
        expect(
          ((outcome as PromiseRejectedResult).reason as Error).message,
        ).toBe(message);
        expect(requestsSent()).toBe(1);
      },
    );
  });

  test('Unresponsive endpoint reaches the caller as a TimeoutError', ({
    given,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured with a short timeout', () => {
      client = createSeamClient({ timeout: 50, retryConfig: NO_RETRIES });
    });

    given('the endpoint does not respond in time', () => {
      holdNextRequestUntilAborted();
    });

    when('the client makes a request', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client shall throw a timeout error', () => {
      expect(requestsSent()).toBe(1);
      expect(outcome.status).toBe('rejected');
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
        TimeoutError,
      );
    });
  });

  test('A body that stops arriving after the headers reaches the caller as a TimeoutError', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured with a short timeout', () => {
      client = createSeamClient({ timeout: 50, retryConfig: NO_RETRIES });
    });

    and(
      'the endpoint sends its headers and then stops sending the body',
      () => {
        queueResponse({
          body: FIRST_PAYLOAD,
          match: STATUS_PATH,
          fault: { kind: 'body-stall', bytes: 12 },
        });
      },
    );

    when('the client makes a request', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client shall throw a timeout error', () => {
      expect(requestsSent()).toBe(1);
      expect(outcome.status).toBe('rejected');
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
        TimeoutError,
      );
    });
  });

  // ── Retry classes ──────────────────────────────────────────────────

  test('HTTP <status> on the first attempt is retried', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      /^ESI answers the first server status request with HTTP (\d+) and the retry with a payload$/,
      (status: string) => {
        queueError(Number(status), 'transient', { match: STATUS_PATH });
        queueResponse({ body: RETRY_PAYLOAD, match: STATUS_PATH });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client resolves with the payload from the retry', () => {
      expectResolvedWith(outcome, RETRY_PAYLOAD);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A 429 whose Retry-After is a date 30 seconds ahead blocks the group until then', ({
    given,
    and,
    when,
    then,
  }) => {
    let statusClient: StatusClient;
    let limiter: RateLimiter;
    let retryAfter: string;
    let outcome: Outcome;

    given('a request pipeline without retries', () => {
      ({ statusClient, limiter } = statusClientWithRateLimiter());
    });

    and(
      'ESI answers the server status request with HTTP 429 and a Retry-After date 30 seconds ahead',
      () => {
        retryAfter = httpDateAhead(30);
        queueError(429, 'Too many requests', {
          match: STATUS_PATH,
          headers: { 'retry-after': retryAfter },
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(statusClient.getStatus());
    });

    then(
      'the status rate-limit group is blocked until the Retry-After date',
      () => {
        expectEsiError(outcome, 429);
        expect(requestsSent()).toBe(1);
        expect(limiter.getGroupStatus('status')?.blockedUntil).toBe(
          Date.parse(retryAfter),
        );
      },
    );
  });

  test('HTTP <status> on the first attempt is retried once the rate limiter allows it', ({
    given,
    and,
    when,
    then,
  }) => {
    let statusClient: StatusClient;
    let outcome: Outcome;

    given(
      'a request pipeline with retries enabled and its rate limiter in test mode',
      () => {
        statusClient = statusClientWithTestModeRateLimiter();
      },
    );

    and(
      /^ESI answers the first server status request with HTTP (\d+) and the retry with a payload$/,
      (status: string) => {
        queueError(Number(status), 'throttled', { match: STATUS_PATH });
        queueResponse({ body: RETRY_PAYLOAD, match: STATUS_PATH });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(statusClient.getStatus());
    });

    then('the client resolves with the payload from the retry', () => {
      expectResolvedWith(outcome, RETRY_PAYLOAD);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A connection reset part way through the body is retried', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      'ESI resets the connection part way through the first server status body and answers the retry with a payload',
      () => {
        queueResponse({
          body: FIRST_PAYLOAD,
          match: STATUS_PATH,
          fault: { kind: 'body-error', code: 'ECONNRESET', bytes: 12 },
        });
        queueResponse({ body: RETRY_PAYLOAD, match: STATUS_PATH });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client resolves with the payload from the retry', () => {
      expectResolvedWith(outcome, RETRY_PAYLOAD);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A timed-out first attempt is retried', ({ given, and, when, then }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled and a 50 millisecond timeout', () => {
      client = createSeamClient({ timeout: 50 });
    });

    and(
      'ESI holds the first server status request past the timeout and answers the retry at once',
      () => {
        holdNextRequestUntilAborted();
        queueResponse({ body: RETRY_PAYLOAD, match: STATUS_PATH });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client resolves with the payload from the retry', () => {
      expectResolvedWith(outcome, RETRY_PAYLOAD);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('HTTP <status> is rejected without a retry', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      /^ESI answers the server status request with HTTP (\d+)$/,
      (status: string) => {
        queueError(Number(status), 'not retryable', { match: STATUS_PATH });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then(
      /^the client rejects with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expectEsiError(outcome, Number(status));
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A name resolution POST answered with 503 is not retried', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and('ESI answers the name resolution request with HTTP 503', () => {
      queueError(503, 'unavailable', { match: NAMES_PATH });
    });

    when('the client posts identifiers for name resolution', async () => {
      outcome = await settle(
        client.universe.postNamesAndCategories([RESOLVED_NAMES[0]!.id]),
      );
    });

    then(
      /^the client rejects with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expectEsiError(outcome, Number(status));
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
      expect(sentRequests()[0]!.method).toBe('POST');
    });
  });

  test('A name resolution POST answered with 503 is retried when mutations may be retried', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled for mutations', () => {
      client = createSeamClient({
        retryConfig: { ...SEAM_RETRY, retryMutations: true },
      });
    });

    and(
      'ESI answers the first name resolution request with HTTP 503 and the retry with names',
      () => {
        queueError(503, 'unavailable', { match: NAMES_PATH });
        queueResponse({ body: RESOLVED_NAMES, match: NAMES_PATH });
      },
    );

    when('the client posts identifiers for name resolution', async () => {
      outcome = await settle(
        client.universe.postNamesAndCategories([RESOLVED_NAMES[0]!.id]),
      );
    });

    then('the client resolves with the names from the retry', () => {
      expectResolvedWith(outcome, RESOLVED_NAMES);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  // ── Circuit states ─────────────────────────────────────────────────

  test('A call after the failure threshold is refused without a request', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    const outcomes: Outcome[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with no retries$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold));
      },
    );

    and(
      /^ESI answers the server status request with HTTP (\d+) (\d+) times$/,
      (status: string, times: string) => {
        queueError(Number(status), 'unavailable', {
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when(
      /^the client requests the server status (\d+) times$/,
      async (times: string) => {
        for (let i = 0; i < Number(times); i++) {
          outcomes.push(await settle(client.status.getStatus()));
        }
      },
    );

    then(
      /^the first (\d+) calls reject with an EsiError carrying status (\d+)$/,
      (count: string, status: string) => {
        for (const outcome of outcomes.slice(0, Number(count))) {
          expectEsiError(outcome, Number(status));
        }
      },
    );

    and('the last call rejects with CircuitOpenError', () => {
      expectCircuitOpen(outcomes[outcomes.length - 1]);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('An open server status circuit leaves the dogma attribute index reachable', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with no retries$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold));
      },
    );

    and('the circuit for the server status endpoint has opened', async () => {
      queueError(503, 'unavailable', { match: STATUS_PATH });
      expectEsiError(await settle(client.status.getStatus()), 503);
    });

    and('ESI answers the dogma attribute index request with a payload', () => {
      queueResponse({
        body: DOGMA_ATTRIBUTE_IDS,
        match: DOGMA_ATTRIBUTES_PATH,
      });
    });

    when('the client requests the dogma attribute index', async () => {
      outcome = await settle(client.dogma.getAttributes());
    });

    then('the client resolves with the dogma attribute identifiers', () => {
      expectResolvedWith(outcome, DOGMA_ATTRIBUTE_IDS);
    });

    and('the circuit for the server status endpoint is open', () => {
      expect(circuitState(client, STATUS_PATH)).toBe('open');
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Repeated 404s leave the circuit closed', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    const outcomes: Outcome[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with no retries$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold));
      },
    );

    and(
      /^ESI answers the server status request with HTTP (\d+) (\d+) times$/,
      (status: string, times: string) => {
        queueError(Number(status), 'not found', {
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when(
      /^the client requests the server status (\d+) times$/,
      async (times: string) => {
        for (let i = 0; i < Number(times); i++) {
          outcomes.push(await settle(client.status.getStatus()));
        }
      },
    );

    then(
      /^the first (\d+) calls reject with an EsiError carrying status (\d+)$/,
      (count: string, status: string) => {
        expect(outcomes).toHaveLength(Number(count));
        for (const outcome of outcomes) {
          expectEsiError(outcome, Number(status));
        }
      },
    );

    and('the circuit for the server status endpoint is closed', () => {
      expect(circuitState(client, STATUS_PATH)).toBe('closed');
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A failed probe reopens the circuit', ({ given, and, when, then }) => {
    let client: EsiClient;
    let resetMs: number;
    const outcomes: Outcome[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures? and resets after (\d+) milliseconds, with no retries or deduplication$/,
      (threshold: string, reset: string) => {
        resetMs = Number(reset);
        client = circuitClient(Number(threshold), {
          circuitBreakerConfig: {
            failureThreshold: Number(threshold),
            resetTimeoutMs: resetMs,
          },
          enableRequestDeduplication: false,
        });
      },
    );

    and('the circuit for the server status endpoint has opened', async () => {
      queueError(503, 'unavailable', { match: STATUS_PATH });
      expectEsiError(await settle(client.status.getStatus()), 503);
    });

    and('the reset timeout has elapsed', async () => {
      await sleep(resetMs + 20);
    });

    and('ESI answers the server status probe with HTTP 503', () => {
      queueError(503, 'still unavailable', { match: STATUS_PATH });
    });

    when(
      /^the client requests the server status (\d+) times$/,
      async (times: string) => {
        for (let i = 0; i < Number(times); i++) {
          outcomes.push(await settle(client.status.getStatus()));
        }
      },
    );

    then('the first call rejects with an EsiError carrying status 503', () => {
      expectEsiError(outcomes[0], 503);
    });

    and('the last call rejects with CircuitOpenError', () => {
      expectCircuitOpen(outcomes[outcomes.length - 1]);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      // The opening failure plus the failed probe; the refused call sent none.
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A second call while the probe is in flight is refused without a request', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let resetMs: number;
    let outcomes: Outcome[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures? and resets after (\d+) milliseconds, with no retries or deduplication$/,
      (threshold: string, reset: string) => {
        resetMs = Number(reset);
        client = circuitClient(Number(threshold), {
          circuitBreakerConfig: {
            failureThreshold: Number(threshold),
            resetTimeoutMs: resetMs,
          },
          enableRequestDeduplication: false,
        });
      },
    );

    and('the circuit for the server status endpoint has opened', async () => {
      queueError(503, 'unavailable', { match: STATUS_PATH });
      expectEsiError(await settle(client.status.getStatus()), 503);
    });

    and('the reset timeout has elapsed', async () => {
      await sleep(resetMs + 20);
    });

    and(
      /^ESI answers the server status probe with a payload after (\d+) milliseconds$/,
      (delay: string) => {
        queueResponse({
          match: STATUS_PATH,
          body: FIRST_PAYLOAD,
          delayMs: Number(delay),
        });
      },
    );

    when('the client requests the server status twice at once', async () => {
      outcomes = await Promise.allSettled([
        client.status.getStatus(),
        client.status.getStatus(),
      ]);
    });

    then('the first call resolves with the server status', () => {
      expectResolvedWith(outcomes[0], FIRST_PAYLOAD);
    });

    and('the last call rejects with CircuitOpenError', () => {
      expectCircuitOpen(outcomes[outcomes.length - 1]);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      // The opening failure and the probe; the call behind the probe sent none.
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A slow success that lands after the circuit opened leaves it open', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with no retries or deduplication$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold), {
          enableRequestDeduplication: false,
        });
      },
    );

    and(
      /^ESI answers the first server status request with a payload after (\d+) milliseconds$/,
      (delay: string) => {
        queueResponse({
          match: STATUS_PATH,
          body: FIRST_PAYLOAD,
          delayMs: Number(delay),
        });
      },
    );

    and(
      /^ESI answers the second server status request with HTTP (\d+)$/,
      (status: string) => {
        queueError(Number(status), 'unavailable', { match: STATUS_PATH });
      },
    );

    when('the client requests the server status twice at once', async () => {
      outcomes = await Promise.allSettled([
        client.status.getStatus(),
        client.status.getStatus(),
      ]);
    });

    then('the first call resolves with the server status', () => {
      expectResolvedWith(outcomes[0], FIRST_PAYLOAD);
    });

    and(
      /^the last call rejects with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expectEsiError(outcomes[outcomes.length - 1], Number(status));
      },
    );

    and('the circuit for the server status endpoint is open', () => {
      expect(circuitState(client, STATUS_PATH)).toBe('open');
    });
  });

  test('The second of four attempts opens the circuit and ends the call', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with retries enabled$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold), { retryConfig: SEAM_RETRY });
      },
    );

    and(
      /^ESI answers the server status request with HTTP (\d+) (\d+) times$/,
      (status: string, times: string) => {
        queueError(Number(status), 'unavailable', {
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client rejects with CircuitOpenError', () => {
      expectCircuitOpen(outcome);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  // ── Deduplication of in-flight requests ────────────────────────────

  test('Market orders whose second page fails four times are fetched again from page 1', ({
    given,
    and,
    when,
    then,
  }) => {
    const regionId = 10000002;
    const order = (orderId: number) => ({
      order_id: orderId,
      type_id: 34,
      location_id: 60003760,
      volume_total: 10,
      volume_remain: 5,
      min_volume: 1,
      price: 5.5,
      is_buy_order: false,
      system_id: 30000142,
      duration: 90,
      issued: '2026-09-01T00:00:00Z',
      range: 'region',
    });
    const pageOne = [order(6000000001), order(6000000002)];
    const pageTwo = [order(6000000003)];
    const firstPage = /orders\/\?order_type=all$/;
    const secondPage = /[?&]page=2$/;
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      /^ESI answers the market orders request with (\d+) pages, failing page 2 with HTTP (\d+) (\d+) times$/,
      (pages: string, status: string, times: string) => {
        const pageHeaders = { etag: '"orders-page-1"', 'x-pages': pages };
        queueResponse({
          match: firstPage,
          headers: pageHeaders,
          body: pageOne,
          times: 2,
        });
        queueError(Number(status), 'unavailable', {
          match: secondPage,
          times: Number(times),
        });
        queueResponse({
          match: secondPage,
          headers: { 'x-pages': pages },
          body: pageTwo,
        });
      },
    );

    when('the client requests the market orders', async () => {
      outcome = await settle(client.market.getMarketOrders(regionId));
    });

    then('the client resolves with the orders from both pages', () => {
      expectResolvedWith(outcome, [...pageOne, ...pageTwo]);
    });

    and('the repeated page 1 request carried no If-None-Match header', () => {
      const pageOneRequests = sentRequests().filter((r) =>
        firstPage.test(r.url.toString()),
      );
      expect(pageOneRequests).toHaveLength(2);
      expect(pageOneRequests[1]!.headers['if-none-match']).toBeUndefined();
    });

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Two concurrent server status requests share one HTTP request', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the server status request after (\d+) milliseconds with a payload$/,
      (delay: string) => {
        queueResponse({
          body: FIRST_PAYLOAD,
          delayMs: Number(delay),
          match: STATUS_PATH,
        });
      },
    );

    when('the client requests the server status twice at once', async () => {
      outcomes = await Promise.allSettled([
        client.status.getStatus(),
        client.status.getStatus(),
      ]);
    });

    then('both calls resolve with the payload', () => {
      expect(outcomes).toHaveLength(2);
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, FIRST_PAYLOAD);
      }
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A concurrent online request under a new access token is not coalesced', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the character online request after (\d+) milliseconds with a payload (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: ONLINE_PAYLOAD,
          delayMs: Number(delay),
          match: ONLINE_PATH,
          times: Number(times),
        });
      },
    );

    when(
      'the client requests the character online status, changes its access token, and requests it again before the first resolves',
      async () => {
        const first = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        // Let the first request reach the transport before the second starts.
        // Requests only coalesce while one is in flight, so without this the
        // scenario would pass whatever the deduplication key is.
        await new Promise((resolve) => setTimeout(resolve, 5));
        client.setAccessToken('a-second-characters-token');
        const second = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        outcomes = await Promise.allSettled([first, second]);
      },
    );

    then('both calls resolve with the online payload', () => {
      expect(outcomes).toHaveLength(2);
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, ONLINE_PAYLOAD);
      }
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A concurrent online request under a refreshed token ESI has not yet accepted is not coalesced', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the character online request after (\d+) milliseconds with a payload (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: ONLINE_PAYLOAD,
          delayMs: Number(delay),
          match: ONLINE_PATH,
          times: Number(times),
        });
      },
    );

    when(
      /^the client requests the character online status under an SSO token for character (\d+), replaces it with a new SSO token for that character, and requests it again before the first resolves$/,
      async (characterId: string) => {
        const id = Number(characterId);
        client.setAccessToken(makeJwt({ characterId: id }));
        const first = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        await new Promise((resolve) => setTimeout(resolve, 5));
        client.setAccessToken(
          makeJwt({ characterId: id, ownerHash: 'rotated' }),
        );
        const second = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        outcomes = await Promise.allSettled([first, second]);
      },
    );

    then('both calls resolve with the online payload', () => {
      expect(outcomes).toHaveLength(2);
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, ONLINE_PAYLOAD);
      }
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A concurrent online request under two accepted tokens for one character is coalesced', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];
    let firstToken: string;
    let secondToken: string;

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI has answered one character online request under each of two SSO tokens for character (\d+)$/,
      async (characterId: string) => {
        const id = Number(characterId);
        firstToken = makeJwt({ characterId: id });
        secondToken = makeJwt({ characterId: id, ownerHash: 'rotated' });
        for (const token of [firstToken, secondToken]) {
          queueResponse({ body: ONLINE_PAYLOAD, match: ONLINE_PATH });
          client.setAccessToken(token);
          await client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        }
      },
    );

    and(
      /^ESI answers the character online request after (\d+) milliseconds with a payload (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: ONLINE_PAYLOAD,
          delayMs: Number(delay),
          match: ONLINE_PATH,
          times: Number(times),
        });
      },
    );

    when(
      'the client requests the character online status under the first of those tokens, switches to the second, and requests it again before the first resolves',
      async () => {
        client.setAccessToken(firstToken);
        const first = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        await new Promise((resolve) => setTimeout(resolve, 5));
        client.setAccessToken(secondToken);
        const second = client.location.getCharacterOnline(ONLINE_CHARACTER_ID);
        outcomes = await Promise.allSettled([first, second]);
      },
    );

    then('both calls resolve with the online payload', () => {
      expect(outcomes).toHaveLength(2);
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, ONLINE_PAYLOAD);
      }
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A contact list read started after a delete does not join one in flight', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let afterDelete: unknown;

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the character contact list after (\d+) milliseconds with (\d+) contacts?$/,
      (delay: string, count: string) => {
        queueResponse({
          body: contactsPayload(Number(count)),
          delayMs: Number(delay),
          match: CONTACTS_PATH,
        });
      },
    );

    and(
      /^ESI answers the character contact delete after (\d+) milliseconds$/,
      (delay: string) => {
        queueResponse({
          status: 204,
          delayMs: Number(delay),
          match: CONTACTS_PATH,
        });
      },
    );

    // The second contact-list response. jest-cucumber binds steps by position,
    // so a step that appears twice is registered twice.
    and(
      /^ESI answers the character contact list after (\d+) milliseconds with (\d+) contacts?$/,
      (delay: string, count: string) => {
        queueResponse({
          body: contactsPayload(Number(count)),
          delayMs: Number(delay),
          match: CONTACTS_PATH,
        });
      },
    );

    when(
      'the client reads the contact list, deletes a contact once that read is in flight, then reads the list again',
      async () => {
        const inFlight = client.contacts.getCharacterContacts(
          CONTACTS_CHARACTER_ID,
        );
        // The first read has to have reached the transport, or there is nothing
        // for the third call to have joined and the scenario proves nothing.
        await new Promise((resolve) => setTimeout(resolve, 5));

        await client.contacts.deleteCharacterContacts(
          CONTACTS_CHARACTER_ID,
          [2001],
        );
        afterDelete = await client.contacts.getCharacterContacts(
          CONTACTS_CHARACTER_ID,
        );
        await inFlight;
      },
    );

    then(
      /^the read after the delete resolves with (\d+) contacts?$/,
      (count: string) => {
        expect(afterDelete).toHaveLength(Number(count));
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Two concurrent callers of a failing request both reject', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the server status request after (\d+) milliseconds with HTTP (\d+)$/,
      (delay: string, status: string) => {
        queueResponse({
          status: Number(status),
          body: { error: 'not found' },
          delayMs: Number(delay),
          match: STATUS_PATH,
        });
      },
    );

    when('the client requests the server status twice at once', async () => {
      outcomes = await Promise.allSettled([
        client.status.getStatus(),
        client.status.getStatus(),
      ]);
    });

    then(
      /^both calls reject with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expect(outcomes).toHaveLength(2);
        for (const outcome of outcomes) {
          expectEsiError(outcome, Number(status));
        }
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A second server status request after the first resolves issues its own request', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    const outcomes: Outcome[] = [];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the server status request after (\d+) milliseconds with a payload (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: FIRST_PAYLOAD,
          delayMs: Number(delay),
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when(
      /^the client requests the server status (\d+) times$/,
      async (times: string) => {
        for (let i = 0; i < Number(times); i++) {
          outcomes.push(await settle(client.status.getStatus()));
        }
      },
    );

    then(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(outcomes.every((o) => o.status === 'fulfilled')).toBe(true);
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Two concurrent server status requests without deduplication issue two requests', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client without request deduplication or an ETag cache', () => {
      client = createSeamClient({
        enableETagCache: false,
        enableRequestDeduplication: false,
      });
    });

    and(
      /^ESI answers the server status request after (\d+) milliseconds with a payload (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: FIRST_PAYLOAD,
          delayMs: Number(delay),
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when('the client requests the server status twice at once', async () => {
      outcomes = await Promise.allSettled([
        client.status.getStatus(),
        client.status.getStatus(),
      ]);
    });

    then('both calls resolve with the payload', () => {
      expect(outcomes).toHaveLength(2);
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, FIRST_PAYLOAD);
      }
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Two concurrent name resolution POSTs issue two requests', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcomes: Outcome[];

    given('a client with request deduplication and no ETag cache', () => {
      client = createSeamClient({ enableETagCache: false });
    });

    and(
      /^ESI answers the name resolution request after (\d+) milliseconds with names (\d+) times$/,
      (delay: string, times: string) => {
        queueResponse({
          body: RESOLVED_NAMES,
          delayMs: Number(delay),
          match: NAMES_PATH,
          times: Number(times),
        });
      },
    );

    when(
      'the client posts identifiers for name resolution twice at once',
      async () => {
        const ids = [RESOLVED_NAMES[0]!.id];
        outcomes = await Promise.allSettled([
          client.universe.postNamesAndCategories(ids),
          client.universe.postNamesAndCategories(ids),
        ]);
      },
    );

    then(/^the client sent (\d+) requests?$/, (count: string) => {
      for (const outcome of outcomes) {
        expectResolvedWith(outcome, RESOLVED_NAMES);
      }
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Streaming name resolution answered with 503 is not retried', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and('ESI answers the name resolution request with HTTP 503', () => {
      queueError(503, 'unavailable', { match: NAMES_PATH });
    });

    when('the client streams name resolution for one identifier', async () => {
      const drain = async () => {
        const pages = client.universe.streamEndpoint('postNamesAndCategories', [
          RESOLVED_NAMES[0]!.id,
        ]);
        for await (const page of pages) void page;
      };
      outcome = await settle(drain());
    });

    then(
      /^the client rejects with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expectEsiError(outcome, Number(status));
      },
    );

    and(/^the client sent (\d+) POST requests?$/, (count: string) => {
      expect(sentRequests().map((r) => r.method)).toEqual(
        Array(Number(count)).fill('POST'),
      );
    });
  });

  test('Corporation projects whose next page fails three times are not returned in part', ({
    given,
    and,
    when,
    then,
  }) => {
    const corporationId = 98000001;
    const projectsPath = `corporations/${corporationId}/projects`;
    let api: ApiClient;
    let outcome: Outcome;

    given('a cursor pagination client without retries', () => {
      api = new ApiClient(
        'bdd-resilience',
        'https://esi.evetech.net',
        'bdd-access-token',
      );
      configureApiClient(api, { retryConfig: NO_RETRIES, logLevel: 'error' });
      const limiter = new RateLimiter({ minDelayMs: 0 });
      limiter.setTestMode(true);
      api.setRateLimiter(limiter);
    });

    and(
      /^ESI answers every corporation projects page after the first with HTTP (\d+)$/,
      (status: string) => {
        queueError(Number(status), 'unavailable', {
          match: projectsPath,
          times: 3,
        });
      },
    );

    when(
      /^the handler fetches every corporation project after a first page of (\d+) projects?$/,
      async (count: string) => {
        const firstPage = Array.from({ length: Number(count) }, (_, i) => ({
          id: `project-${i}`,
        }));
        outcome = await settle(
          CursorPaginationHandler.fetchAll(
            api,
            { endpoint: projectsPath, method: 'GET', requiresAuth: true },
            firstPage,
            { before: null, after: 'cursor-1' },
          ),
        );
      },
    );

    then(
      /^the handler rejects with an EsiError carrying status (\d+)$/,
      (status: string) => {
        expectEsiError(outcome, Number(status));
      },
    );

    and(/^the handler sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  // ── Incomplete pagination ──────────────────────────────────────────

  test('Market orders reported as exactly 1000 pages resolve with every page', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      /^ESI answers the market orders request with (\d+) pages of one order each$/,
      (pages: string) => {
        queueMarketOrderPages(Array(Number(pages)).fill(1));
      },
    );

    when('the client requests the market orders', async () => {
      outcome = await settle(collectMarketOrders(client, 'the eager method'));
    });

    then(
      /^the client resolves with (\d+) orders in page order$/,
      (n: string) => {
        expectResolvedWith(
          outcome,
          Array.from({ length: Number(n) }, (_, i) => pagedOrder(i + 1, 0)),
        );
      },
    );

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('A single empty page of market orders resolves with no orders', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given(
      'a client with retries enabled and incompletePages set to throw',
      () => {
        client = createSeamClient({ incompletePages: 'throw' });
      },
    );

    and('ESI answers the market orders request with one empty page', () => {
      queueMarketOrderPages([0]);
    });

    when('the client requests the market orders', async () => {
      outcome = await settle(collectMarketOrders(client, 'the eager method'));
    });

    then('the client resolves with no orders', () => {
      expectResolvedWith(outcome, []);
    });

    and(/^the client sent (\d+) request$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Market orders reported as 1001 pages are refused after page 1 through <entry point>', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given(
      'a client with retries enabled and incompletePages set to throw',
      () => {
        client = createSeamClient({ incompletePages: 'throw' });
      },
    );

    and(
      /^ESI answers the market orders request with page 1 reporting (\d+) pages$/,
      (reported: string) => {
        queueMarketOrderPages([2], Number(reported));
      },
    );

    when(
      /^the client collects the market orders through (.+)$/,
      async (entryPoint: string) => {
        outcome = await settle(
          collectMarketOrders(client, entryPoint as MarketOrderEntryPoint),
        );
      },
    );

    then(
      /^the walk rejects with an EsiPaginationError whose reason is "([a-z-]+)"$/,
      (reason: string) => {
        expectPaginationError(outcome, reason);
      },
    );

    and(
      /^the error reports (\d+) fetched page of (\d+) with the orders of page 1 as its partial result$/,
      (fetched: string, reported: string) => {
        expectPaginationProgress(outcome, {
          fetchedPages: Number(fetched),
          reportedPages: Number(reported),
          partial: [pagedOrder(1, 0), pagedOrder(1, 1)],
        });
      },
    );

    and(/^the client sent (\d+) request$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Market orders whose page <empty page> of 3 is empty are refused through <entry point>', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    let sizes: number[] = [];

    given(
      'a client with retries enabled and incompletePages set to throw',
      () => {
        client = createSeamClient({ incompletePages: 'throw' });
      },
    );

    and(
      /^ESI answers the market orders request with (\d+) pages, page (\d+) empty$/,
      (pages: string, empty: string) => {
        sizes = queueMarketOrdersUpToEmptyPage(Number(pages), Number(empty));
      },
    );

    when(
      /^the client collects the market orders through (.+)$/,
      async (entryPoint: string) => {
        outcome = await settle(
          collectMarketOrders(client, entryPoint as MarketOrderEntryPoint),
        );
      },
    );

    then(
      /^the walk rejects with an EsiPaginationError whose reason is "([a-z-]+)"$/,
      (reason: string) => {
        expectPaginationError(outcome, reason);
      },
    );

    and(
      /^the error reports (\d+) fetched pages of (\d+) with the orders before page (\d+) as its partial result$/,
      (fetched: string, reported: string, before: string) => {
        expectPaginationProgress(outcome, {
          fetchedPages: Number(fetched),
          reportedPages: Number(reported),
          partial: sizes
            .slice(0, Number(before) - 1)
            .flatMap((size, i) =>
              Array.from({ length: size }, (_, j) => pagedOrder(i + 1, j)),
            ),
        });
      },
    );

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Corporation projects that still have a next page at the limit are not returned in part', ({
    given,
    and,
    when,
    then,
  }) => {
    let api: ApiClient;
    let outcome: Outcome;
    const walk = projectWalk();

    given(
      'a cursor pagination client without retries and incompletePages set to throw',
      () => {
        api = cursorPaginationApiClient('throw');
      },
    );

    and(
      /^ESI answers every corporation projects page with (\d+) projects? and an after cursor$/,
      (count: string) => {
        // The scenario's limit of 3 pages asks for two pages after the
        // first; a third request would find no response.
        walk.queuePage(Number(count), 'cursor-2');
        walk.queuePage(Number(count), 'cursor-3');
      },
    );

    when(
      /^the handler fetches every corporation project after a first page of (\d+) projects?, at most (\d+) pages$/,
      async (count: string, maxPages: string) => {
        outcome = await settle(
          walk.fetchAll(api, Number(count), Number(maxPages)),
        );
      },
    );

    then(
      /^the handler rejects with an EsiPaginationError whose reason is "([a-z-]+)"$/,
      (reason: string) => {
        expectPaginationError(outcome, reason);
      },
    );

    and(
      /^the error reports (\d+) fetched pages with (\d+) projects as its partial result$/,
      (fetched: string, items: string) => {
        expectPaginationProgress(outcome, {
          fetchedPages: Number(fetched),
          reportedPages: undefined,
          partial: walk.served(Number(items)),
        });
      },
    );

    and(/^the handler sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Corporation projects ending in an empty page resolve in full', ({
    given,
    and,
    when,
    then,
  }) => {
    let api: ApiClient;
    let outcome: Outcome;
    const walk = projectWalk();

    given(
      'a cursor pagination client without retries and incompletePages set to throw',
      () => {
        api = cursorPaginationApiClient('throw');
      },
    );

    and(
      /^ESI answers the next corporation projects page with (\d+) projects? and then an empty page with an after cursor$/,
      (count: string) => {
        walk.queuePage(Number(count), 'cursor-2');
        walk.queuePage(0, 'cursor-3');
      },
    );

    when(
      /^the handler fetches every corporation project after a first page of (\d+) projects?, at most (\d+) pages$/,
      async (count: string, maxPages: string) => {
        outcome = await settle(
          walk.fetchAll(api, Number(count), Number(maxPages)),
        );
      },
    );

    then(/^the handler resolves with (\d+) projects$/, (count: string) => {
      expectResolvedWith(outcome, walk.served(Number(count)));
    });

    and(/^the handler sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Corporation projects whose page at the limit has no after cursor resolve in full', ({
    given,
    and,
    when,
    then,
  }) => {
    let api: ApiClient;
    let outcome: Outcome;
    const walk = projectWalk();

    given(
      'a cursor pagination client without retries and incompletePages set to throw',
      () => {
        api = cursorPaginationApiClient('throw');
      },
    );

    and(
      /^ESI answers the next corporation projects page with (\d+) projects? and an after cursor, then (\d+) projects? without one$/,
      (first: string, second: string) => {
        walk.queuePage(Number(first), 'cursor-2');
        walk.queuePage(Number(second), null);
      },
    );

    when(
      /^the handler fetches every corporation project after a first page of (\d+) projects?, at most (\d+) pages$/,
      async (count: string, maxPages: string) => {
        outcome = await settle(
          walk.fetchAll(api, Number(count), Number(maxPages)),
        );
      },
    );

    then(/^the handler resolves with (\d+) projects$/, (count: string) => {
      expectResolvedWith(outcome, walk.served(Number(count)));
    });

    and(/^the handler sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('A stream of market orders whose page 2 of 3 is empty is refused after yielding page 1', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    const yielded: unknown[] = [];

    given(
      'a client with retries enabled and incompletePages set to throw',
      () => {
        client = createSeamClient({ incompletePages: 'throw' });
      },
    );

    and(
      /^ESI answers the market orders request with (\d+) pages, page (\d+) empty$/,
      (pages: string, empty: string) => {
        queueMarketOrdersUpToEmptyPage(Number(pages), Number(empty));
      },
    );

    when('the client streams the market orders', async () => {
      const drain = async () => {
        for await (const page of client.market.streamMarketOrders(
          PAGED_REGION_ID,
        )) {
          yielded.push(...page.data);
        }
      };
      outcome = await settle(drain());
    });

    then(
      /^the walk rejects with an EsiPaginationError whose reason is "([a-z-]+)"$/,
      (reason: string) => {
        expectPaginationError(outcome, reason);
      },
    );

    and('the stream yielded the orders of page 1 before the error', () => {
      expect(yielded).toEqual([pagedOrder(1, 0), pagedOrder(1, 1)]);
    });

    and('the error counts the orders of page 1 without carrying them', () => {
      const error = (outcome as PromiseRejectedResult)
        .reason as EsiPaginationError;
      expect(error.itemCount).toBe(2);
      expect(error.partial).toEqual([]);
      expect(error.fetchedPages).toBe(2);
      expect(error.reportedPages).toBe(3);
    });

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Market orders whose page 2 of 3 is empty resolve with page 1 through <entry point>', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    let sizes: number[] = [];

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      /^ESI answers the market orders request with (\d+) pages, page (\d+) empty$/,
      (pages: string, empty: string) => {
        sizes = queueMarketOrdersUpToEmptyPage(Number(pages), Number(empty));
      },
    );

    when(
      /^the client collects the market orders through (.+)$/,
      async (entryPoint: string) => {
        outcome = await settle(
          collectMarketOrders(client, entryPoint as MarketOrderEntryPoint),
        );
      },
    );

    then(
      /^the client resolves with the orders before page (\d+)$/,
      (page: string) => {
        const before = Array.from(
          { length: Number(page) - 1 },
          (_, i) => i + 1,
        );
        expectResolvedWith(outcome, ordersOfPages(sizes, before));
      },
    );

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Market orders whose page 2 of 3 is empty are collected around it by the fetch-all helper', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    const sizes = [2, 0, 2];

    given('a client with retries enabled', () => {
      client = createSeamClient();
    });

    and(
      'ESI answers the market orders request with 3 pages, page 2 empty and page 3 holding orders',
      () => {
        queueMarketOrderPages(sizes);
      },
    );

    when(
      'the client collects the market orders through the fetch-all helper',
      async () => {
        outcome = await settle(
          collectMarketOrders(client, 'the fetch-all helper'),
        );
      },
    );

    then('the client resolves with the orders of pages 1 and 3', () => {
      expectResolvedWith(outcome, ordersOfPages(sizes, [1, 3]));
    });

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('A walk of market orders that stops at an empty page warns once', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let logger: RecordingLogger;

    given('a client with retries enabled and a recording logger', () => {
      logger = recordingLogger();
      client = createSeamClient({ logger });
    });

    and(
      /^ESI answers the market orders request with (\d+) pages, page (\d+) empty$/,
      (pages: string, empty: string) => {
        queueMarketOrdersUpToEmptyPage(Number(pages), Number(empty));
      },
    );

    when(
      'the client collects the market orders through the eager method',
      async () => {
        await settle(collectMarketOrders(client, 'the eager method'));
      },
    );

    then(
      /^the logger received one warning naming incompletePages for reason "([a-z-]+)"$/,
      (reason: string) => {
        expectIncompletePagesWarning(logger, reason);
      },
    );
  });

  test('A walk of market orders reported as 1001 pages warns once at page 1000', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let logger: RecordingLogger;

    given('a client with retries enabled and a recording logger', () => {
      logger = recordingLogger();
      client = createSeamClient({ logger });
    });

    and(
      /^ESI answers the market orders request with (\d+) pages reported and (\d+) pages of one order each$/,
      (reported: string, pages: string) => {
        queueMarketOrderPages(Array(Number(pages)).fill(1), Number(reported));
      },
    );

    when(
      'the client collects the market orders through the eager method',
      async () => {
        await settle(collectMarketOrders(client, 'the eager method'));
      },
    );

    then(
      /^the logger received one warning naming incompletePages for reason "([a-z-]+)"$/,
      (reason: string) => {
        expectIncompletePagesWarning(logger, reason);
      },
    );

    and(/^the client sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  test('Corporation projects that still have a next page at the limit resolve with the pages fetched', ({
    given,
    and,
    when,
    then,
  }) => {
    let api: ApiClient;
    let outcome: Outcome;
    const walk = projectWalk();

    given('a cursor pagination client without retries', () => {
      api = cursorPaginationApiClient();
    });

    and(
      /^ESI answers every corporation projects page with (\d+) projects? and an after cursor$/,
      (count: string) => {
        // The scenario's limit of 3 pages asks for two pages after the
        // first; a third request would find no response.
        walk.queuePage(Number(count), 'cursor-2');
        walk.queuePage(Number(count), 'cursor-3');
      },
    );

    when(
      /^the handler fetches every corporation project after a first page of (\d+) projects?, at most (\d+) pages$/,
      async (count: string, maxPages: string) => {
        outcome = await settle(
          walk.fetchAll(api, Number(count), Number(maxPages)),
        );
      },
    );

    then(/^the handler resolves with (\d+) projects$/, (count: string) => {
      expectResolvedWith(outcome, walk.served(Number(count)));
    });

    and(/^the handler sent (\d+) requests$/, (count: string) => {
      expect(sentRequests()).toHaveLength(Number(count));
    });
  });

  // ── Typed errors: network, configuration, parse, safe mode ─────────

  test('A refused connection on every attempt reaches the caller as an EsiNetworkError', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured for the status endpoint', () => {
      client = createSeamClient({ retryConfig: NO_RETRIES });
    });

    and('ESI refuses the connection for the server status request', () => {
      queueResponse({
        match: STATUS_PATH,
        fault: { kind: 'connection-error', code: 'ECONNREFUSED' },
      });
    });

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then(
      'the client rejects with an EsiNetworkError that is retryable and is not a TimeoutError',
      () => {
        expect(outcome.status).toBe('rejected');
        const reason = (outcome as PromiseRejectedResult).reason as unknown;
        expect(reason).toBeInstanceOf(EsiNetworkError);
        expect(reason).not.toBeInstanceOf(TimeoutError);
        expect((reason as EsiNetworkError).retryable).toBe(true);
        expect((reason as EsiNetworkError).cause).toBeDefined();
      },
    );
  });

  test('A configuration error thrown by the transport reaches the caller as itself', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    const thrown = new EsiConfigurationError(
      'CONFIGURATION_ERROR',
      'the transport has no answer for the server status',
    );

    given('a client configured for the status endpoint', () => {
      client = createSeamClient({ retryConfig: NO_RETRIES });
    });

    and(
      'the transport rejects the server status request with a configuration error',
      () => {
        queueResponse({
          match: STATUS_PATH,
          fault: { kind: 'thrown', error: thrown },
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then('the client rejects with that same configuration error', () => {
      expect(outcome.status).toBe('rejected');
      const reason = (outcome as PromiseRejectedResult).reason as unknown;
      expect(reason).toBe(thrown);
      expect(reason).not.toBeInstanceOf(EsiNetworkError);
    });

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('Online status requested without an access token is refused as a configuration fault', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;
    const savedToken = process.env.ESI_ACCESS_TOKEN;

    afterEach(() => {
      if (savedToken === undefined) delete process.env.ESI_ACCESS_TOKEN;
      else process.env.ESI_ACCESS_TOKEN = savedToken;
    });

    given('a client configured with no access token', () => {
      delete process.env.ESI_ACCESS_TOKEN;
      client = createSeamClient({
        accessToken: undefined,
        retryConfig: NO_RETRIES,
      });
    });

    when("the client requests a character's online status", async () => {
      outcome = await settle(
        client.location.getCharacterOnline(ONLINE_CHARACTER_ID),
      );
    });

    then(
      'the client rejects with an EsiConfigurationError carrying the code NO_AUTH_TOKEN',
      () => {
        expect(outcome.status).toBe('rejected');
        const reason = (outcome as PromiseRejectedResult).reason as unknown;
        expect(reason).toBeInstanceOf(EsiConfigurationError);
        expect((reason as EsiConfigurationError).code).toBe('NO_AUTH_TOKEN');
        expect((reason as EsiConfigurationError).message).toMatch(
          /^\[NO_AUTH_TOKEN\] /,
        );
        expect((reason as EsiConfigurationError).message).not.toContain(
          'ESIJS_ERROR',
        );
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A server status answered with an HTML page is rejected as a parse error', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured for the status endpoint', () => {
      client = createSeamClient();
    });

    and(
      'ESI answers the server status request with HTTP 200 and an HTML page',
      () => {
        queueResponse({
          match: STATUS_PATH,
          headers: { 'content-type': 'text/html' },
          body: HTML_ERROR_PAGE,
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then(
      'the client rejects with an EsiParseError that is not retryable',
      () => {
        expect(outcome.status).toBe('rejected');
        const reason = (outcome as PromiseRejectedResult).reason as unknown;
        expect(reason).toBeInstanceOf(EsiParseError);
        expect((reason as EsiParseError).code).toBe('JSON_PARSE_ERROR');
        expect((reason as EsiParseError).retryable).toBe(false);
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A server status answered with an HTML page is requested once', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    let outcome: Outcome;

    given('a client configured for the status endpoint', () => {
      client = createSeamClient();
    });

    and(
      'ESI answers the server status request with HTTP 200 and an HTML page',
      () => {
        queueResponse({
          match: STATUS_PATH,
          headers: { 'content-type': 'text/html' },
          body: HTML_ERROR_PAGE,
        });
      },
    );

    when('the client requests the server status', async () => {
      outcome = await settle(client.status.getStatus());
    });

    then(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(outcome.status).toBe('rejected');
      expect(requestsSent()).toBe(Number(count));
    });
  });

  test('A safe-mode call refused by an open circuit carries the CircuitOpenError', ({
    given,
    and,
    when,
    then,
  }) => {
    let client: EsiClient;
    const results: EsiResult<unknown>[] = [];

    given(
      /^a client whose circuit breaker opens after (\d+) failures?, with no retries$/,
      (threshold: string) => {
        client = circuitClient(Number(threshold));
      },
    );

    and(
      /^ESI answers the server status request with HTTP (\d+) (\d+) times?$/,
      (status: string, times: string) => {
        queueError(Number(status), 'unavailable', {
          match: STATUS_PATH,
          times: Number(times),
        });
      },
    );

    when(
      /^the client requests the server status (\d+) times in safe mode$/,
      async (times: string) => {
        const safe = client.status.withSafeMode();
        for (let i = 0; i < Number(times); i++) {
          results.push(await safe.getStatus());
        }
      },
    );

    then(
      'the last result has failed with a CircuitOpenError that is not retryable',
      () => {
        const last = results[results.length - 1]!;
        expect(last.ok).toBe(false);
        if (last.ok) return;
        expect(last.error).toBeInstanceOf(CircuitOpenError);
        expect(last.error.retryable).toBe(false);
        expect((last.error as CircuitOpenError).retryAfterMs).toBeGreaterThan(
          0,
        );
      },
    );

    and(/^the client sent (\d+) requests?$/, (count: string) => {
      expect(requestsSent()).toBe(Number(count));
    });
  });
});
