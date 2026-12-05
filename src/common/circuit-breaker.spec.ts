import { CircuitBreaker } from './circuit-breaker.js';

describe('CircuitBreaker', () => {
  let now = 0;
  const breaker = () => new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 1000, now: () => now });

  beforeEach(() => {
    now = 0;
  });

  it('opens after consecutive failures and fails fast', () => {
    const circuit = breaker();

    circuit.recordFailure();
    circuit.recordFailure();
    expect(circuit.allowRequest()).toBe(true);

    circuit.recordFailure();
    expect(circuit.currentState).toBe('open');
    expect(circuit.allowRequest()).toBe(false);
  });

  it('lets a single probe through after the reset timeout and closes on success', () => {
    const circuit = breaker();
    [1, 2, 3].forEach(() => circuit.recordFailure());

    now = 1000;
    expect(circuit.allowRequest()).toBe(true);
    expect(circuit.currentState).toBe('half_open');
    expect(circuit.allowRequest()).toBe(false);

    circuit.recordSuccess();
    expect(circuit.currentState).toBe('closed');
    expect(circuit.allowRequest()).toBe(true);
  });

  it('re-opens when the probe fails', () => {
    const circuit = breaker();
    [1, 2, 3].forEach(() => circuit.recordFailure());

    now = 1000;
    circuit.allowRequest();
    circuit.recordFailure();

    expect(circuit.currentState).toBe('open');
    expect(circuit.allowRequest()).toBe(false);
  });

  it('resets the failure count after a success', () => {
    const circuit = breaker();

    circuit.recordFailure();
    circuit.recordFailure();
    circuit.recordSuccess();
    circuit.recordFailure();

    expect(circuit.currentState).toBe('closed');
  });
});
