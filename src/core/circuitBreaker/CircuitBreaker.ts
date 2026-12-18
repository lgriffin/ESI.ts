import type { ApiClient } from '../ApiClient';
import { logWarn, logInfo } from '../logger/clientLog';
import type { CircuitState, ICircuitBreaker } from './ICircuitBreaker';
import { CircuitOpenError } from '../util/error';
import { nowOn } from '../clock';
import type { Clock } from '../ports/Clock';

export { CircuitOpenError };
// CircuitState moved to ICircuitBreaker.ts so the interface no longer imports
// its implementation; re-exported here for existing importers.
export type { CircuitState };

export interface CircuitBreakerConfig {
  failureThreshold?: number | undefined;
  resetTimeoutMs?: number | undefined;
  halfOpenMaxAttempts?: number | undefined;
  staleThresholdMs?: number | undefined;
  /** 'resolved' (default, current behavior) | 'template' (group by endpoint template path) */
  keyStrategy?: 'resolved' | 'template' | undefined;
  /** Interval in ms for automatic cleanup of stale circuits. 0 or undefined disables. Recommended value: staleThresholdMs. */
  cleanupIntervalMs?: number | undefined;
}

interface CircuitRecord {
  state: CircuitState;
  failures: number;
  lastFailureTime: number;
  halfOpenAttempts: number;
}

export class CircuitBreaker implements ICircuitBreaker {
  private readonly circuits: Map<string, CircuitRecord> = new Map();
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenMaxAttempts: number;
  private readonly staleThresholdMs: number;
  private readonly keyStrategy: 'resolved' | 'template';
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private client: ApiClient | null = null;

  setClient(client: ApiClient | null): void {
    this.client = client;
  }

  /**
   * @param clock - where the breaker reads time for its reset timeout and
   *   stale-circuit checks. Defaults to the wall clock.
   */
  constructor(
    config: CircuitBreakerConfig = {},
    private readonly clock?: Clock | undefined,
  ) {
    this.failureThreshold = config.failureThreshold ?? 5;
    this.resetTimeoutMs = config.resetTimeoutMs ?? 30_000;
    this.halfOpenMaxAttempts = config.halfOpenMaxAttempts ?? 1;
    this.staleThresholdMs = config.staleThresholdMs ?? 3_600_000;
    this.keyStrategy = config.keyStrategy ?? 'resolved';

    const cleanupIntervalMs = config.cleanupIntervalMs;
    if (cleanupIntervalMs !== undefined && cleanupIntervalMs > 0) {
      this.startCleanupTimer(cleanupIntervalMs);
    }
  }

  private getKey(endpoint: string): string {
    return endpoint.split('?')[0]!;
  }

  private getOrCreate(key: string): CircuitRecord {
    let record = this.circuits.get(key);
    if (!record) {
      record = {
        state: 'closed',
        failures: 0,
        lastFailureTime: 0,
        halfOpenAttempts: 0,
      };
      this.circuits.set(key, record);
    }
    return record;
  }

  checkCircuit(endpoint: string): void {
    const key = this.getKey(endpoint);
    const record = this.getOrCreate(key);

    if (record.state === 'closed') return;

    if (record.state === 'open') {
      const elapsed = nowOn(this.clock) - record.lastFailureTime;
      if (elapsed >= this.resetTimeoutMs) {
        record.state = 'half-open';
        // This call is the first probe, so it counts towards halfOpenMaxAttempts.
        record.halfOpenAttempts = 1;
        logInfo(
          this.client,
          `Circuit half-open for ${key}, allowing probe request`,
          { key },
        );
        return;
      }
      const remainingMs = this.resetTimeoutMs - elapsed;
      throw new CircuitOpenError(key, record.failures, remainingMs);
    }

    if (record.state === 'half-open') {
      if (record.halfOpenAttempts >= this.halfOpenMaxAttempts) {
        throw new CircuitOpenError(key, record.failures, this.resetTimeoutMs);
      }
      record.halfOpenAttempts++;
    }
  }

  recordSuccess(endpoint: string): void {
    const key = this.getKey(endpoint);
    const record = this.circuits.get(key);
    if (!record) return;

    // A success while open comes from a call admitted before the circuit
    // opened. Only a half-open probe may close the circuit.
    if (record.state === 'open') return;

    if (record.state === 'half-open') {
      logInfo(this.client, `Circuit closed for ${key} after successful probe`, {
        key,
      });
    }

    record.state = 'closed';
    record.failures = 0;
    record.halfOpenAttempts = 0;
  }

  recordFailure(endpoint: string, statusCode: number): void {
    // statusCode 0 = network/timeout; 420/429 = rate limited; >=500 = server errors
    if (
      statusCode !== 0 &&
      statusCode < 500 &&
      statusCode !== 420 &&
      statusCode !== 429
    ) {
      return;
    }

    const key = this.getKey(endpoint);
    const record = this.getOrCreate(key);

    record.failures++;
    record.lastFailureTime = nowOn(this.clock);

    if (record.state === 'half-open') {
      record.state = 'open';
      logWarn(
        this.client,
        `Circuit re-opened for ${key} after failed probe (${record.failures} failures)`,
        { key, failures: record.failures },
      );
      return;
    }

    if (record.failures >= this.failureThreshold) {
      record.state = 'open';
      logWarn(
        this.client,
        `Circuit opened for ${key} after ${record.failures} consecutive failures`,
        { key, failures: record.failures },
      );
    }
  }

  getState(endpoint: string): CircuitState {
    const key = this.getKey(endpoint);
    const record = this.circuits.get(key);
    if (!record) return 'closed';

    if (record.state === 'open') {
      const elapsed = nowOn(this.clock) - record.lastFailureTime;
      if (elapsed >= this.resetTimeoutMs) {
        return 'half-open';
      }
    }

    return record.state;
  }

  getStats(): {
    totalCircuits: number;
    openCircuits: number;
    circuits: Record<string, { state: CircuitState; failures: number }>;
  } {
    const circuits: Record<string, { state: CircuitState; failures: number }> =
      {};
    let openCircuits = 0;

    for (const [key, record] of this.circuits.entries()) {
      const state = this.getState(key);
      // eslint-disable-next-line security/detect-object-injection
      circuits[key] = { state, failures: record.failures };
      if (state === 'open') openCircuits++;
    }

    return {
      totalCircuits: this.circuits.size,
      openCircuits,
      circuits,
    };
  }

  reset(endpoint?: string): void {
    if (endpoint) {
      this.circuits.delete(this.getKey(endpoint));
    } else {
      this.circuits.clear();
    }
  }

  cleanup(): number {
    const now = nowOn(this.clock);
    let cleaned = 0;
    for (const [key, record] of this.circuits.entries()) {
      if (
        record.state === 'closed' &&
        record.failures === 0 &&
        record.lastFailureTime > 0 &&
        now - record.lastFailureTime > this.staleThresholdMs
      ) {
        this.circuits.delete(key);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      logInfo(
        this.client,
        `Circuit breaker cleanup: removed ${cleaned} stale circuits`,
        {
          cleaned,
        },
      );
    }
    return cleaned;
  }

  getKeyStrategy(): 'resolved' | 'template' {
    return this.keyStrategy;
  }

  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.circuits.clear();
  }

  shutdown(): void {
    this.destroy();
  }

  private startCleanupTimer(intervalMs: number): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanup();
    }, intervalMs);
    // Don't prevent process exit (important for test runners and CLI tools)
    this.cleanupTimer.unref();
  }
}
