import { describe, expect, it } from 'vitest';
import { createSlidingWindowLimiter } from './limiter.js';

// A clock the test controls, so no test waits for real time to pass.
function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('createSlidingWindowLimiter', () => {
  it('allows exactly `limit` hits in the window and refuses the next one', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 3, windowMs: 60_000, now: clock.now });

    const results = [1, 2, 3, 4].map(() => limiter.hit('ip-a').allowed);

    expect(results).toEqual([true, true, true, false]);
  });

  it('says how many whole seconds until the oldest hit leaves the window', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 60_000, now: clock.now });
    limiter.hit('ip-a');
    clock.advance(10_000);
    limiter.hit('ip-a');
    clock.advance(5_500);

    // The first hit leaves the window 60 s after it happened: 60 - 15.5 = 44.5 → 45 s.
    expect(limiter.hit('ip-a')).toEqual({ allowed: false, retryAfterSeconds: 45 });
  });

  it('allows again once the oldest hit has left the window (sliding, not fixed)', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 60_000, now: clock.now });
    limiter.hit('ip-a'); // t = 0
    clock.advance(30_000);
    limiter.hit('ip-a'); // t = 30 s
    clock.advance(30_001); // t = 60.001 s: the first hit has left, the second has not

    expect(limiter.hit('ip-a').allowed).toBe(true);
    expect(limiter.hit('ip-a').allowed).toBe(false);
  });

  it('does not count refused hits, so retrying while blocked does not extend the block', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 60_000, now: clock.now });
    limiter.hit('ip-a');
    for (let i = 0; i < 5; i += 1) {
      clock.advance(10_000);
      limiter.hit('ip-a');
    }
    clock.advance(10_001); // 60.001 s after the only allowed hit

    expect(limiter.hit('ip-a').allowed).toBe(true);
  });

  it('keeps a separate window per key', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 60_000, now: clock.now });

    expect(limiter.hit('ip-a').allowed).toBe(true);
    expect(limiter.hit('ip-b').allowed).toBe(true);
    expect(limiter.hit('ip-a').allowed).toBe(false);
  });

  it('forgets keys with no recent hits, so memory does not grow forever', () => {
    const clock = fakeClock();
    const limiter = createSlidingWindowLimiter({ limit: 5, windowMs: 60_000, now: clock.now });
    limiter.hit('ip-a');
    limiter.hit('ip-b');
    expect(limiter.trackedKeys()).toBe(2);

    clock.advance(60_001);
    limiter.hit('ip-c');

    expect(limiter.trackedKeys()).toBe(1);
  });

  it.each([
    [{ limit: 0, windowMs: 1000 }],
    [{ limit: 1.5, windowMs: 1000 }],
    [{ limit: 1, windowMs: 0 }],
  ])('rejects invalid settings %j', (settings) => {
    expect(() => createSlidingWindowLimiter(settings)).toThrow();
  });
});
