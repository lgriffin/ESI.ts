import { ApiClient } from './ApiClient';
import { nowOn } from './clock';
import { buildDedupeKey } from './cache/cacheKey';
import { logInfo } from './logger/clientLog';

import {
  answeredWithNoContent,
  trySpecAwareCacheHit,
  cacheResponse,
  currentWriteGeneration,
  hasCachedEntry,
  invalidateAfterWrite,
  handleEarlyStatus,
  handleErrorResponse,
  readEsiErrorReason,
  wrapError,
  handleCursorPagination,
  handleOffsetPagination,
  applyResponseInterceptors,
  executeSingleFetch,
  fetchOnePage,
  parseJsonBody,
  resolveCache,
  resolveRateLimiter,
  resolveCircuitBreaker,
  resolveRetryStrategy,
} from './requestPipeline';
export type { EsiHandlerResponse } from './requestPipeline';
import type { EsiHandlerResponse } from './requestPipeline';
import type { TextResponse } from './endpoints/EndpointDefinition';

// --- Main request orchestration ---

/**
 * One call through the pipeline: the endpoint (path and query, after the base
 * URL), its method and body, and the endpoint definition's flags.
 */
export interface RequestSpec {
  endpoint: string;
  method: string;
  body?: unknown;
  /** Default false. */
  requiresAuth?: boolean | undefined;
  /** Default true. */
  useETag?: boolean | undefined;
  templatePath?: string | undefined;
  requestTimeout?: number | undefined;
  textResponse?: TextResponse | undefined;
  /** Default false. */
  emptyWhenNoContent?: boolean | undefined;
}

const executeRequest = async (
  client: ApiClient,
  request: RequestSpec,
): Promise<EsiHandlerResponse> => {
  const { endpoint, method, body, requestTimeout, templatePath } = request;
  const { textResponse, emptyWhenNoContent } = request;
  const requiresAuth = request.requiresAuth ?? false;
  const useETag = request.useETag ?? true;
  const startTime = nowOn(client.getClock());
  const finish = (r: EsiHandlerResponse) => {
    r.responseTimeMs = nowOn(client.getClock()) - startTime;
    const rawUrl = `${client.getLink()}/${endpoint}`;
    return applyResponseInterceptors(
      client,
      r,
      rawUrl,
      endpoint,
      method,
      startTime,
    );
  };

  try {
    const writeGeneration = currentWriteGeneration(client, resolveCache);
    const revalidating =
      useETag &&
      method === 'GET' &&
      hasCachedEntry(
        client,
        `${client.getLink()}/${endpoint}`,
        resolveCache,
        requiresAuth,
      );
    const { response, parsed, url, authorization } = await executeSingleFetch(
      client,
      {
        endpoint,
        method,
        body,
        requiresAuth,
        useETag,
        requestTimeout,
        templatePath,
        accept: textResponse?.accept,
      },
      { resolveCache, resolveRateLimiter, resolveCircuitBreaker },
    );

    if (response.status === 201 || response.status === 204) {
      invalidateAfterWrite(client, method, endpoint, resolveCache);
    }

    if (response.status === 201) {
      let data: unknown;
      try {
        data = (await response.json()) as unknown;
      } catch {
        data = undefined;
      }
      return finish({ headers: parsed.raw, body: data, status: 201 });
    }

    // ESI answers an expired public contract with a 200 and Content-Length 0
    // where its spec says 204. Only endpoints that opt in read that as no
    // content; elsewhere an empty body is a JSON_PARSE_ERROR. A 204 reads as
    // no content on every endpoint (handleEarlyStatus).
    if (
      emptyWhenNoContent &&
      response.status === 200 &&
      answeredWithNoContent(response)
    ) {
      logInfo(client, `No Content for endpoint: ${url}`, { status: 200 });
      return finish({ headers: parsed.raw, body: undefined, status: 200 });
    }

    if (
      response.status === 304 &&
      revalidating &&
      !hasCachedEntry(client, url, resolveCache, requiresAuth, authorization)
    ) {
      // The entry this request revalidated left the cache while it was in
      // flight (a write to its path evicted it, or it expired), so the 304 has
      // no body to stand for. The repeat finds no entry, sends no
      // If-None-Match and gets the current representation.
      return await executeRequest(client, request);
    }

    const earlyResult = handleEarlyStatus(
      client,
      response.status,
      url,
      parsed,
      { useETag, resolveCache, requiresAuth, authorization },
    );
    if (earlyResult) return finish(earlyResult);

    if (!response.ok) {
      const staleOrThrow = handleErrorResponse(
        client,
        response,
        url,
        parsed,
        { useETag, resolveCache, requiresAuth, authorization },
        await readEsiErrorReason(response),
      );
      return finish(staleOrThrow);
    }

    const data = textResponse
      ? await response.text()
      : await parseJsonBody(client, response, url);
    // A multi-page response is cached by handleOffsetPagination once every
    // page is in. Caching page 1 here would let a retried call revalidate
    // against page 1 alone and resolve with it after a 304.
    if (parsed.xPages <= 1 || parsed.hasCursorPagination) {
      cacheResponse(client, url, method, endpoint, parsed, data, {
        useETag,
        resolveCache,
        templatePath,
        requiresAuth,
        sentAtWriteGeneration: writeGeneration,
        authorization,
      });
    }

    const cursorResult = handleCursorPagination(parsed, data);
    if (cursorResult) return finish(cursorResult);

    const pageFetch = async (paginatedEndpoint: string): Promise<unknown[]> => {
      // Each page asks again, so a token the identity rotated mid-walk is sent.
      if (requiresAuth && client.getIdentity()) await client.prepareToken(true);
      const result = await fetchOnePage(
        client,
        {
          endpoint: paginatedEndpoint,
          method,
          body,
          requiresAuth,
          useETag: false,
          requestTimeout,
          templatePath,
          emptyWhenNoContent,
        },
        { resolveCache, resolveRateLimiter, resolveCircuitBreaker },
      );
      return Array.isArray(result.data)
        ? (result.data as unknown[])
        : [result.data];
    };

    const paginatedResult = await handleOffsetPagination(
      client,
      { endpoint, method, requiresAuth, body, templatePath },
      { parsed, data, url },
      pageFetch,
      {
        useETag,
        resolveCache,
        sentAtWriteGeneration: writeGeneration,
        authorization,
      },
    );
    return finish(paginatedResult);
  } catch (error: unknown) {
    wrapError(error, client);
  }
};

export const handleSinglePageRequest = async (
  client: ApiClient,
  request: Omit<RequestSpec, 'useETag' | 'textResponse'>,
): Promise<EsiHandlerResponse> => {
  const { endpoint, method, body, templatePath, requestTimeout } = request;
  const requiresAuth = request.requiresAuth ?? false;
  const emptyWhenNoContent = request.emptyWhenNoContent ?? false;
  if (requiresAuth && client.getIdentity()) await client.prepareToken(true);
  // No If-None-Match: this path keeps no cache of its own, so a 304 would
  // leave it with no body to return (#292).
  const doExecute = () =>
    fetchOnePage(
      client,
      {
        endpoint,
        method,
        body,
        requiresAuth,
        useETag: false,
        requestTimeout,
        templatePath,
        emptyWhenNoContent,
      },
      { resolveCache, resolveRateLimiter, resolveCircuitBreaker },
    ).then(({ data, parsed }) => ({
      headers: parsed.raw,
      body: data,
    }));

  const retryStrategy = resolveRetryStrategy(client);

  return retryStrategy.execute<EsiHandlerResponse>(doExecute, {
    client,
    endpoint,
    method,
    requiresAuth,
    refreshToken: client.hasTokenProvider()
      ? () => client.refreshToken().then(() => {})
      : undefined,
  });
};

export const handleRequest = async (
  client: ApiClient,
  request: RequestSpec,
): Promise<EsiHandlerResponse> => {
  const { endpoint, method, body, templatePath } = request;
  const requiresAuth = request.requiresAuth ?? false;
  // Before the cache lookup: an identity view's cache key names its token.
  // Guarded, so a client with no identity starts its lookup on this tick.
  if (requiresAuth && client.getIdentity()) await client.prepareToken(true);
  const rawUrl = `${client.getLink()}/${endpoint}`;
  const startTime = nowOn(client.getClock());
  const specCacheHit = (): Promise<EsiHandlerResponse> | null => {
    const hit = trySpecAwareCacheHit(
      client,
      rawUrl,
      method,
      templatePath,
      resolveCache,
      requiresAuth,
    );
    return hit
      ? applyResponseInterceptors(
          client,
          hit,
          rawUrl,
          endpoint,
          method,
          startTime,
        )
      : null;
  };
  const specHit = specCacheHit();
  if (specHit) return specHit;

  const doExecute = () => executeRequest(client, request);

  const dedup = client.getDeduplicator();
  const canDedup = dedup && method === 'GET' && !body;

  let attempted = false;
  const operation = () => {
    // A retry waited out a backoff, during which a concurrent call may have
    // cached a fresh copy. Serve it rather than spend another request.
    const retryHit = attempted ? specCacheHit() : null;
    attempted = true;
    if (retryHit) return retryHit;
    // Keyed by identity as well as endpoint: one client can hold more than one
    // token over its life, and two concurrent authenticated GETs under
    // different tokens must not be answered from one response.
    return canDedup
      ? dedup.dedupe<EsiHandlerResponse>(
          buildDedupeKey(endpoint, client, requiresAuth),
          doExecute,
        )
      : doExecute();
  };

  const retryStrategy = resolveRetryStrategy(client);

  return retryStrategy.execute<EsiHandlerResponse>(operation, {
    client,
    endpoint,
    method,
    requiresAuth,
    refreshToken: client.hasTokenProvider()
      ? () => client.refreshToken().then(() => {})
      : undefined,
  });
};
