import { EsiError, EsiTokenRefreshError } from './util/error';
import { CircuitOpenError } from './circuitBreaker/CircuitBreaker';
import { RetryConfig, retryDelay } from './util/retry';
import { sleep } from './util/sleep';
import { logInfo, logWarn, logError } from './logger/clientLog';
import type { IRetryStrategy, RetryContext } from './IRetryStrategy';

// RetryContext moved to IRetryStrategy.ts so the interface no longer imports
// its implementation; re-exported here for existing importers.
export type { RetryContext };

export class RetryStrategy implements IRetryStrategy {
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly retryMutations: boolean;

  constructor(config?: RetryConfig) {
    this.maxRetries = config?.maxRetries ?? 0;
    this.baseDelayMs = config?.baseDelayMs ?? 1000;
    this.maxDelayMs = config?.maxDelayMs ?? 30000;
    this.retryMutations = config?.retryMutations ?? false;
  }

  async execute<T>(
    operation: () => Promise<T>,
    context: RetryContext,
  ): Promise<T> {
    const canRetryMethod = context.method === 'GET' || this.retryMutations;

    let lastError: unknown;
    let refreshAttempted = false;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error: unknown) {
        if (error instanceof CircuitOpenError) {
          throw error;
        }

        if (!refreshAttempted && this.isRefreshable(error, context)) {
          refreshAttempted = true;
          await this.refreshToken(context);
          // Re-enter the loop so post-refresh failures use normal retry/error handling
          // (and are never mislabeled as TOKEN_REFRESH_FAILED).
          attempt--;
          continue;
        }

        if (
          error instanceof EsiError &&
          error.retryable &&
          canRetryMethod &&
          attempt < this.maxRetries
        ) {
          await this.backOff(error, attempt, context);
          lastError = error;
          continue;
        }

        throw error;
      }
    }

    throw lastError;
  }

  /** A 401 on an authenticated request that has a way to refresh its token. */
  private isRefreshable(
    error: unknown,
    context: RetryContext,
  ): context is RetryContext & { refreshToken: () => Promise<void> } {
    return (
      error instanceof EsiError &&
      error.statusCode === 401 &&
      context.requiresAuth &&
      !!context.refreshToken
    );
  }

  /**
   * Refresh the token once. An EsiError from the refresh is rethrown as it
   * is; anything else becomes an EsiTokenRefreshError.
   */
  private async refreshToken(
    context: RetryContext & { refreshToken: () => Promise<void> },
  ): Promise<void> {
    logInfo(context.client, 'Received 401, attempting token refresh...', {
      endpoint: context.endpoint,
    });
    try {
      await context.refreshToken();
    } catch (refreshError: unknown) {
      if (refreshError instanceof EsiError) {
        throw refreshError;
      }
      const msg =
        refreshError instanceof Error
          ? refreshError.message
          : String(refreshError);
      logError(context.client, `Token refresh failed: ${msg}`, {
        endpoint: context.endpoint,
      });
      throw new EsiTokenRefreshError(refreshError);
    }
    logInfo(context.client, 'Token refreshed, retrying request', {
      endpoint: context.endpoint,
    });
  }

  /** Wait out the backoff before the next attempt, on the client's clock. */
  private async backOff(
    error: EsiError,
    attempt: number,
    context: RetryContext,
  ): Promise<void> {
    const delay = retryDelay(attempt, this.baseDelayMs, this.maxDelayMs);
    logWarn(
      context.client,
      `Request to ${context.endpoint} failed (${error.statusCode}), retrying in ${Math.round(delay)}ms (attempt ${attempt + 1}/${this.maxRetries})`,
      { method: context.method, statusCode: error.statusCode },
    );
    const clock = context.client?.getClock();
    await (clock ? clock.sleep(delay) : sleep(delay));
  }
}
