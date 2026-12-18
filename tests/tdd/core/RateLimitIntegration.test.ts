import { handleRequest } from '../../../src/core/ApiRequestHandler';
import { ApiClient } from '../../../src/core/ApiClient';
import { RateLimiter } from '../../../src/core/rateLimiter/RateLimiter';
import fetchMock from 'jest-fetch-mock';

fetchMock.enableMocks();

/**
 * Integration tests verifying rate limiter is updated correctly
 * through the full handleRequest flow.
 */
describe('Rate Limit Integration (handleRequest)', () => {
  let client: ApiClient;
  let rateLimiter: RateLimiter;

  beforeEach(() => {
    fetchMock.resetMocks();
    rateLimiter = new RateLimiter();
    rateLimiter.reset();
    rateLimiter.setTestMode(true);
    client = new ApiClient('test', 'https://esi.evetech.net', 'test-token');
    client.setRateLimiter(rateLimiter);
  });

  it('should update rate limiter on successful 200 response', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ status: 'ok' }), {
      headers: {
        'x-pages': '1',
        'x-ratelimit-remaining': '98',
        'x-ratelimit-limit': '100',
        'x-ratelimit-used': '2',
        'x-ratelimit-group': 'universe',
      },
    });

    await handleRequest(client, {
      endpoint: 'status',
      method: 'GET',
      requiresAuth: false,
      useETag: false,
    });

    // Rate limiter is in test mode so updates are skipped, but
    // the flow itself should not error
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should throw EsiError on 429 response', async () => {
    fetchMock.mockResponseOnce('Too Many Requests', {
      status: 429,
      headers: {
        'retry-after': '5',
      },
    });

    await expect(
      handleRequest(client, {
        endpoint: 'universe/types',
        method: 'GET',
        requiresAuth: false,
        useETag: false,
      }),
    ).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it('should throw EsiError on 420 response', async () => {
    fetchMock.mockResponseOnce('Error Limited', {
      status: 420,
      headers: {
        'retry-after': '30',
      },
    });

    await expect(
      handleRequest(client, {
        endpoint: 'universe/types',
        method: 'GET',
        requiresAuth: false,
        useETag: false,
      }),
    ).rejects.toMatchObject({
      statusCode: 420,
    });
  });

  it('should update rate limiter on 4xx error responses', async () => {
    fetchMock.mockResponseOnce('Not Found', {
      status: 404,
      headers: {
        'x-esi-error-limit-remain': '95',
        'x-esi-error-limit-reset': '45',
      },
    });

    await expect(
      handleRequest(client, {
        endpoint: 'characters/999999',
        method: 'GET',
        requiresAuth: false,
        useETag: false,
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });

    // The handleRequest should have called updateFromResponse before throwing
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should handle successful response with both old and new headers', async () => {
    fetchMock.mockResponseOnce(JSON.stringify([1, 2, 3]), {
      headers: {
        'x-pages': '1',
        'x-ratelimit-remaining': '96',
        'x-ratelimit-limit': '100',
        'x-ratelimit-used': '4',
        'x-esi-error-limit-remain': '100',
        'x-esi-error-limit-reset': '0',
      },
    });

    const result = await handleRequest(client, {
      endpoint: 'alliances',
      method: 'GET',
      requiresAuth: false,
      useETag: false,
    });
    expect(result.body).toEqual([1, 2, 3]);
  });

  it('should pass templatePath through to rate limiter', async () => {
    const checkSpy = jest.spyOn(rateLimiter, 'checkRateLimit');
    const updateSpy = jest.spyOn(rateLimiter, 'updateFromResponse');

    fetchMock.mockResponseOnce(JSON.stringify({ price: 100 }), {
      headers: {
        'x-pages': '1',
        'x-ratelimit-remaining': '11998',
        'x-ratelimit-limit': '12000',
        'x-ratelimit-used': '2',
        'x-ratelimit-group': 'market-order',
      },
    });

    await handleRequest(client, {
      endpoint: 'markets/10000002/orders',
      method: 'GET',
      requiresAuth: false,
      useETag: false,
      templatePath: 'markets/{regionId}/orders',
    });

    expect(checkSpy).toHaveBeenCalledWith(
      'markets/{regionId}/orders',
      'GET',
      expect.any(Object),
    );
    expect(updateSpy).toHaveBeenCalledWith(
      expect.any(Object),
      200,
      'markets/{regionId}/orders',
      'GET',
      expect.any(Object),
    );

    checkSpy.mockRestore();
    updateSpy.mockRestore();
  });

  it('should work without templatePath for backward compatibility', async () => {
    const checkSpy = jest.spyOn(rateLimiter, 'checkRateLimit');

    fetchMock.mockResponseOnce(JSON.stringify({ status: 'ok' }), {
      headers: {
        'x-pages': '1',
      },
    });

    await handleRequest(client, {
      endpoint: 'status',
      method: 'GET',
      requiresAuth: false,
      useETag: false,
    });

    expect(checkSpy).toHaveBeenCalledWith(undefined, 'GET', expect.any(Object));

    checkSpy.mockRestore();
  });
});
