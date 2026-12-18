import { ApiClient, FetchLike } from './ApiClient';
import { IRateLimiter } from './rateLimiter/IRateLimiter';
import { RateLimiter } from './rateLimiter/RateLimiter';
import { ICache } from './cache/ICache';
import { CircuitBreaker } from './circuitBreaker/CircuitBreaker';

/** Assembles a bare `ApiClient` from parts, for the custom domain clients. */
export class ApiClientBuilder {
  private clientId!: string;
  private link!: string;
  private accessToken?: string | undefined;
  private rateLimiter?: IRateLimiter | undefined;
  private cache?: ICache | undefined;
  private circuitBreaker?: CircuitBreaker | undefined;
  private _timeout?: number | undefined;
  private _fetch?: FetchLike | undefined;

  setClientId(clientId: string): this {
    this.clientId = clientId;
    return this;
  }

  setLink(link: string): this {
    this.link = link;
    return this;
  }

  setAccessToken(accessToken?: string): this {
    this.accessToken = accessToken;
    return this;
  }

  setRateLimiter(limiter: IRateLimiter): this {
    this.rateLimiter = limiter;
    return this;
  }

  setCache(cache: ICache): this {
    this.cache = cache;
    return this;
  }

  setCircuitBreaker(cb: CircuitBreaker): this {
    this.circuitBreaker = cb;
    return this;
  }

  setTimeout(timeout: number): this {
    this._timeout = timeout;
    return this;
  }

  setFetch(fn: FetchLike): this {
    this._fetch = fn;
    return this;
  }

  build(): ApiClient {
    const client = new ApiClient(this.clientId, this.link, this.accessToken);
    if (this.rateLimiter) {
      client.setRateLimiter(this.rateLimiter);
    } else {
      const rateLimiter = new RateLimiter();
      rateLimiter.setClient(client);
      client.setRateLimiter(rateLimiter);
    }
    if (this.cache) client.setCache(this.cache);
    if (this.circuitBreaker) client.setCircuitBreaker(this.circuitBreaker);
    if (this._timeout !== undefined) client.setTimeout(this._timeout);
    if (this._fetch) client.setFetch(this._fetch);
    return client;
  }
}
