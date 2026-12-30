import { ApiClient } from '../ApiClient';
import { markTokenAccepted } from '../cache/cacheKey';
import {
  EsiError,
  EsiNetworkError,
  EsiParseError,
  TimeoutError,
} from '../util/error';
import { logInfo, logWarn, logError } from '../logger/clientLog';
import { parseHeaders, ParsedHeaders } from '../util/headersUtil';
import { ICache } from '../cache/ICache';
import { IRateLimiter } from '../rateLimiter/IRateLimiter';
import { ICircuitBreaker } from '../circuitBreaker/ICircuitBreaker';
import { buildRequestHeaders } from './headers';
import { applyRequestMiddleware } from './middlewareBridge';
import {
  answeredWithNoContent,
  readEsiErrorReason,
  statusMessage,
} from './statusHandling';

export interface RawFetchResult {
  response: Response;
  parsed: ParsedHeaders;
  url: string;
  /** The Authorization header the request carried, if any. */
  authorization?: string | undefined;
}

/** What one HTTP request asks for: the stages read it, none changes it. */
export interface FetchRequest {
  endpoint: string;
  method: string;
  body?: unknown;
  requiresAuth: boolean;
  useETag: boolean;
  requestTimeout?: number | undefined;
  templatePath?: string | undefined;
  /** Accept header; `application/json` when absent. */
  accept?: string | undefined;
  /** Read a 200 with no content as an empty page (`fetchOnePage` only). */
  emptyWhenNoContent?: boolean | undefined;
}

/** Where a request finds the client's cache, rate limiter and breaker. */
export interface PipelineResolvers {
  resolveCache: (client: ApiClient) => ICache | null;
  resolveRateLimiter: (client: ApiClient) => IRateLimiter;
  resolveCircuitBreaker: (client: ApiClient) => ICircuitBreaker | null;
}

export interface SingleFetchResult {
  data: unknown;
  parsed: ParsedHeaders;
  url: string;
}

/**
 * An abort from the request timer. Matched by name because DOMException is not
 * an `instanceof Error` in every runtime.
 */
function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * A request that never produced an HTTP response (DNS, connection reset, TLS).
 * Status 0 makes it an EsiError like every other request failure, and
 * retryable for GET; the original error is kept as `cause`.
 */
function networkError(err: unknown, url: string): EsiNetworkError {
  const reason = err instanceof Error ? err.message : String(err);
  return new EsiNetworkError(reason, url, err);
}

/**
 * A redirect the fetch did not follow: a 3xx other than 304, or the opaque
 * redirect a browser returns for `redirect: 'manual'`.
 */
function isRedirect(response: Response): boolean {
  if (response.type === 'opaqueredirect') return true;
  return (
    response.status >= 300 && response.status < 400 && response.status !== 304
  );
}

/**
 * The error a refused redirect is reported with. It names only the target's
 * origin, so a token or query in the Location header never reaches the
 * message. An opaque redirect hides its status and target, and is reported
 * as a 302.
 */
function redirectRefused(
  response: Response,
  url: string,
  parsed: ParsedHeaders,
): EsiError {
  const status = response.status >= 300 ? response.status : 302;
  let target = 'a location the runtime did not disclose';
  const location = response.headers.get('location');
  if (location) {
    try {
      target = new URL(location, url).origin;
    } catch {
      target = 'an unparsable location';
    }
  }
  return new EsiError(
    status,
    `Redirect refused: ESI answered ${status} with a redirect to ${target}, and the client does not follow redirects`,
    url,
    parsed.requestId ?? undefined,
  );
}

/**
 * Read the whole body while the request timer is still running, then let
 * `text()` and `json()` answer from that copy. Later stages read the body
 * after this function returns, when a stalled or reset stream would no longer
 * be under the timeout or classed as a network failure.
 */
function replayBody(response: Response, text: string): void {
  Object.defineProperties(response, {
    text: { value: () => Promise.resolve(text), configurable: true },
    json: {
      value: () => Promise.resolve(text).then((t) => JSON.parse(t) as unknown),
      configurable: true,
    },
  });
}

/**
 * Send the request under the timeout, reading the whole body before the timer
 * stops. A failure becomes a TimeoutError or an EsiNetworkError; an EsiError
 * from the transport passes through.
 */
async function fetchWithTimeout(
  client: ApiClient,
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  options.signal = controller.signal;
  try {
    const response = await client.getFetch()(url, options);
    // The timeout covers the body as well as the headers, and a body that
    // fails to arrive is a network failure, not a malformed response.
    // Read here rather than in an async helper: every request takes this path.
    if (typeof response.text === 'function') {
      replayBody(response, await response.text());
    }
    return response;
  } catch (err) {
    // A transport that already speaks the SDK's error language (a test
    // double refusing a request it has no answer for) is passed through:
    // wrapping it as a network failure would rename it and retry it.
    if (err instanceof EsiError) throw err;
    if (isAbortError(err)) {
      throw new TimeoutError(timeoutMs, url);
    }
    throw networkError(err, url);
  } finally {
    clearTimeout(timer);
  }
}

/** A 2xx or 304 to the bearer token the request carried accepts that token. */
function noteTokenAccepted(
  client: ApiClient,
  response: Response,
  req: { headers: Record<string, string> },
): void {
  if (!response.ok && response.status !== 304) return;
  const sent = req.headers['Authorization'];
  if (sent) markTokenAccepted(client, sent);
}

/** 5xx, 420 and 429 count against the circuit; any other status is a success. */
function recordOutcome(
  cb: ICircuitBreaker,
  cbKey: string,
  status: number,
): void {
  if (status >= 500 || status === 420 || status === 429) {
    cb.recordFailure(cbKey, status);
  } else {
    cb.recordSuccess(cbKey);
  }
}

/**
 * Execute a single HTTP fetch with rate limiting, circuit breaker, and timeout.
 */
export async function executeSingleFetch(
  client: ApiClient,
  request: FetchRequest,
  resolvers: PipelineResolvers,
): Promise<RawFetchResult> {
  const {
    endpoint,
    method,
    body,
    requiresAuth,
    useETag,
    requestTimeout,
    templatePath,
    accept,
  } = request;
  const { resolveCache, resolveRateLimiter, resolveCircuitBreaker } = resolvers;
  const rawUrl = `${client.getLink()}/${endpoint}`;
  const builtHeaders = buildRequestHeaders(
    client,
    { url: rawUrl, method, requiresAuth, useETag, body, accept },
    resolveCache,
  ) as Record<string, string>;

  const req = await applyRequestMiddleware(
    client,
    rawUrl,
    endpoint,
    method,
    builtHeaders,
    body,
  );

  // Redirects are never followed: the host allowlist is checked on the base
  // URL, so a redirect would carry the request, and with it the path and any
  // body, to a host nothing checked (security model P6). A redirect arrives
  // as its own 3xx response and is refused below.
  const options: RequestInit = {
    method,
    headers: req.headers,
    redirect: 'manual',
    ...(req.body ? { body: JSON.stringify(req.body) } : {}),
  };

  const url = req.url;
  logInfo(client, `Hitting endpoint: ${url}`, { method, endpoint });

  const cb = resolveCircuitBreaker(client);
  const cbKey =
    cb && templatePath && cb.getKeyStrategy?.() === 'template'
      ? templatePath
      : endpoint;

  if (cb) cb.checkCircuit(cbKey);

  let cbRecorded = false;

  try {
    const rateLimiter = resolveRateLimiter(client);
    await rateLimiter.checkRateLimit(templatePath, method, req.headers);

    let response: Response;
    try {
      response = await fetchWithTimeout(
        client,
        url,
        options,
        requestTimeout ?? client.getTimeout(),
      );
    } catch (err) {
      if (cb) {
        cb.recordFailure(cbKey, 0);
        cbRecorded = true;
      }
      throw err;
    }

    const parsed = parseHeaders(response.headers);

    // A 2xx or 304 to a bearer token is ESI accepting it: from here the
    // character it names keys what this client serves without a request.
    if (requiresAuth) noteTokenAccepted(client, response, req);

    rateLimiter.updateFromResponse(
      parsed.raw,
      response.status,
      templatePath,
      method,
      req.headers,
    );

    if (cb) {
      recordOutcome(cb, cbKey, response.status);
      cbRecorded = true;
    }

    if (parsed.warning) {
      logWarn(
        client,
        `ESI Warning ${parsed.warning.code}: ${parsed.warning.message}`,
        {
          url,
          warningCode: parsed.warning.code,
        },
      );
    }

    if (isRedirect(response)) throw redirectRefused(response, url, parsed);

    return {
      response,
      parsed,
      url,
      authorization: req.headers['Authorization'],
    };
  } finally {
    if (cb && !cbRecorded) {
      cb.recordFailure(cbKey, 0);
    }
  }
}

/**
 * Parse a JSON response body, throwing on parse failure.
 */
export async function parseJsonBody(
  client: ApiClient | null | undefined,
  response: Response,
  _url: string,
): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (jsonError) {
    const msg =
      jsonError instanceof Error ? jsonError.message : String(jsonError);
    logError(client, `Failed to parse JSON response: ${msg}`, { url: _url });
    throw new EsiParseError(`Invalid JSON response: ${msg}`, _url, jsonError);
  }
}

/**
 * Fetch a single page: execute the fetch, check for errors, parse JSON.
 * With `emptyWhenNoContent`, a page ESI answers with no content
 * (`answeredWithNoContent`) is an empty page instead of failing to parse.
 */
export async function fetchOnePage(
  client: ApiClient,
  request: FetchRequest,
  resolvers: PipelineResolvers,
): Promise<SingleFetchResult> {
  const { endpoint, method, body, requiresAuth, useETag } = request;
  const { requestTimeout, templatePath } = request;
  const emptyWhenNoContent = request.emptyWhenNoContent ?? false;
  const { resolveCache, resolveRateLimiter, resolveCircuitBreaker } = resolvers;
  const { response, parsed, url } = await executeSingleFetch(
    client,
    {
      endpoint,
      method,
      body,
      requiresAuth,
      useETag,
      requestTimeout,
      templatePath,
    },
    { resolveCache, resolveRateLimiter, resolveCircuitBreaker },
  );

  if (!response.ok) {
    const text = statusMessage(response);
    const reason = await readEsiErrorReason(response);
    throw new EsiError(
      response.status,
      reason ? `${text}: ${reason}` : text,
      url,
      parsed.requestId ?? undefined,
    );
  }

  if (emptyWhenNoContent && answeredWithNoContent(response)) {
    logInfo(client, `No Content for endpoint: ${url}`, {
      status: response.status,
    });
    return { data: [], parsed, url };
  }

  const data = await parseJsonBody(client, response, url);
  return { data, parsed, url };
}
