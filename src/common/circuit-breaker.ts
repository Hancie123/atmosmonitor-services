export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  /** Consecutive failures that trip the breaker. */
  failureThreshold: number;
  /** How long the breaker stays open before a single trial request is allowed. */
  resetTimeoutMs: number;
  now?: () => number;
}

/**
 * Minimal circuit breaker (closed → open → half-open → closed).
 *
 * While open, callers fail fast instead of piling requests onto an unhealthy
 * dependency. After `resetTimeoutMs` one probe is let through: success closes
 * the circuit, failure re-opens it.
 */
export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  get currentState(): CircuitState {
    return this.state;
  }

  allowRequest(): boolean {
    if (this.state === 'closed') {
      return true;
    }

    if (this.state === 'open' && this.now() - this.openedAt >= this.options.resetTimeoutMs) {
      this.state = 'half_open';
    }

    if (this.state === 'half_open' && !this.probeInFlight) {
      this.probeInFlight = true;

      return true;
    }

    return false;
  }

  recordSuccess(): void {
    this.state = 'closed';
    this.failures = 0;
    this.probeInFlight = false;
  }

  recordFailure(): void {
    this.probeInFlight = false;
    this.failures++;

    if (this.state === 'half_open' || this.failures >= this.options.failureThreshold) {
      this.state = 'open';
      this.openedAt = this.now();
    }
  }
}
