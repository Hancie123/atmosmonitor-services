import { CircuitBreaker } from '../common/circuit-breaker.js';
import type { Mock } from 'vitest';
import { CoreUnavailableError, type AuthenticatedDevice, type CoreClient } from '../core-client/core-client.js';
import { AuthenticationUnavailableError, DeviceAuthenticator } from './device-authenticator.js';

const DEVICE: AuthenticatedDevice = {
  device: { uuid: 'd-1', name: 'Roof sensor', location_id: 7 },
  report_interval_seconds: 60,
};

describe('DeviceAuthenticator', () => {
  let now: number;
  let authenticate: Mock<CoreClient['authenticate']>;
  let authenticator: DeviceAuthenticator;

  beforeEach(() => {
    now = 0;
    authenticate = vi.fn<CoreClient['authenticate']>();
    authenticator = new DeviceAuthenticator(
      { authenticate },
      {
        ttlMs: 60_000,
        negativeTtlMs: 10_000,
        staleTtlMs: 900_000,
        maxEntries: 2,
        breaker: new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 30_000, now: () => now }),
        now: () => now,
      },
    );
  });

  it('caches positive lookups for the TTL', async () => {
    authenticate.mockResolvedValue(DEVICE);

    await authenticator.authenticate('atm_a', 'c1');
    now = 59_000;
    await authenticator.authenticate('atm_a', 'c2');
    expect(authenticate).toHaveBeenCalledTimes(1);

    now = 60_000;
    await authenticator.authenticate('atm_a', 'c3');
    expect(authenticate).toHaveBeenCalledTimes(2);
  });

  it('caches unknown tokens briefly', async () => {
    authenticate.mockResolvedValue(null);

    expect(await authenticator.authenticate('atm_bad', 'c1')).toBeNull();
    expect(await authenticator.authenticate('atm_bad', 'c2')).toBeNull();
    expect(authenticate).toHaveBeenCalledTimes(1);

    now = 10_000;
    await authenticator.authenticate('atm_bad', 'c3');
    expect(authenticate).toHaveBeenCalledTimes(2);
  });

  it('serves stale entries while core is down and fails for unknown tokens', async () => {
    authenticate.mockResolvedValueOnce(DEVICE);
    await authenticator.authenticate('atm_a', 'c1');

    authenticate.mockRejectedValue(new CoreUnavailableError('down'));
    now = 120_000;

    expect(await authenticator.authenticate('atm_a', 'c2')).toEqual(DEVICE);
    await expect(authenticator.authenticate('atm_new', 'c3')).rejects.toBeInstanceOf(AuthenticationUnavailableError);
  });

  it('stops calling core while the circuit is open', async () => {
    authenticate.mockRejectedValue(new CoreUnavailableError('down'));

    await expect(authenticator.authenticate('atm_1', 'c')).rejects.toThrow();
    await expect(authenticator.authenticate('atm_2', 'c')).rejects.toThrow();
    await expect(authenticator.authenticate('atm_3', 'c')).rejects.toBeInstanceOf(AuthenticationUnavailableError);

    expect(authenticate).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest entry beyond maxEntries', async () => {
    authenticate.mockResolvedValue(DEVICE);

    await authenticator.authenticate('atm_1', 'c');
    await authenticator.authenticate('atm_2', 'c');
    await authenticator.authenticate('atm_3', 'c');
    await authenticator.authenticate('atm_1', 'c');

    expect(authenticate).toHaveBeenCalledTimes(4);
  });
});
