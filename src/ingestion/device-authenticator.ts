import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { CircuitBreaker } from '../common/circuit-breaker.js';
import type { AuthenticatedDevice, CoreClient } from '../core-client/core-client.js';

export const DEVICE_AUTHENTICATOR = Symbol('DEVICE_AUTHENTICATOR');

export interface DeviceAuthenticatorOptions {
  /** How long a positive lookup is trusted. This is also the worst-case delay before a token revocation takes effect. */
  ttlMs: number;
  /** How long an unknown token is remembered, which stops token-guessing floods from reaching core. */
  negativeTtlMs: number;
  /** While core is down, a positive lookup can still be served for this long (stale-if-error). */
  staleTtlMs: number;
  maxEntries: number;
  breaker: CircuitBreaker;
  now?: () => number;
}

/** Core is unreachable and there is no usable cached answer. */
export class AuthenticationUnavailableError extends Error {
  constructor() {
    super('Device authentication is temporarily unavailable');
    this.name = 'AuthenticationUnavailableError';
  }
}

interface CacheEntry {
  value: AuthenticatedDevice | null;
  storedAt: number;
}

/**
 * Resolves device bearer tokens through core and caches the result at the edge.
 *
 * This is the only synchronous dependency on the ingestion hot path, so it is protected by:
 *  - a TTL cache (most requests never reach core),
 *  - a circuit breaker (fail fast when core is unhealthy),
 *  - stale-if-error (devices that are already known keep reporting during a core outage).
 *
 * Tokens are cached under their SHA-256, so plain tokens are never stored.
 */
export class DeviceAuthenticator {
  private readonly logger = new Logger(DeviceAuthenticator.name);
  private readonly cache = new Map<string, CacheEntry>();
  private readonly now: () => number;

  constructor(
    private readonly core: Pick<CoreClient, 'authenticate'>,
    private readonly options: DeviceAuthenticatorOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  async authenticate(token: string, correlationId: string): Promise<AuthenticatedDevice | null> {
    const key = createHash('sha256').update(token).digest('hex');
    const cached = this.cache.get(key);
    const age = cached ? this.now() - cached.storedAt : Number.POSITIVE_INFINITY;

    if (cached && age < (cached.value ? this.options.ttlMs : this.options.negativeTtlMs)) {
      return cached.value;
    }

    if (!this.options.breaker.allowRequest()) {
      return this.staleOrFail(cached, age);
    }

    try {
      const result = await this.core.authenticate(token, correlationId);
      this.options.breaker.recordSuccess();
      this.store(key, result);

      return result;
    } catch (error) {
      this.options.breaker.recordFailure();
      this.logger.warn(`Core authentication failed (circuit ${this.options.breaker.currentState}): ${(error as Error).message}`);

      return this.staleOrFail(cached, age);
    }
  }

  private staleOrFail(cached: CacheEntry | undefined, age: number): AuthenticatedDevice {
    if (cached?.value && age < this.options.staleTtlMs) {
      return cached.value;
    }

    throw new AuthenticationUnavailableError();
  }

  private store(key: string, value: AuthenticatedDevice | null): void {
    this.cache.delete(key);
    this.cache.set(key, { value, storedAt: this.now() });

    // Maps iterate in insertion order, so the first key is the oldest entry.
    if (this.cache.size > this.options.maxEntries) {
      this.cache.delete(this.cache.keys().next().value!);
    }
  }
}
