import { RateLimiter } from './rate-limiter.js';

describe('RateLimiter', () => {
  it('limits hits per key within a window and resets afterwards', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);

    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('a').allowed).toBe(true);

    const blocked = limiter.hit('a');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);

    expect(limiter.hit('b').allowed).toBe(true);

    now = 60_000;
    expect(limiter.hit('a').allowed).toBe(true);
  });
});
