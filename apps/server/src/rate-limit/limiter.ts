// Sliding-window rate limiter (pure: no timers, no I/O; the clock is injectable).
// Reused for auth (AUTH_RATE_LIMIT_MAX/min per IP), chat (5/10 s per user) and Ask (5/min per user).
//
// For each key we keep the times of its recent *allowed* hits. A hit is allowed
// if fewer than `limit` of them are newer than `windowMs`. Refused hits are not
// stored, so a client that keeps retrying while blocked does not extend its block.

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number; // 0 when allowed
}

export interface SlidingWindowLimiter {
  hit(key: string): RateLimitDecision;
  trackedKeys(): number;
}

export interface LimiterOptions {
  limit: number;
  windowMs: number;
  now?: () => number;
}

export function createSlidingWindowLimiter({
  limit,
  windowMs,
  now = Date.now,
}: LimiterOptions): SlidingWindowLimiter {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('limit must be a whole number of at least 1');
  }
  if (!(windowMs > 0)) {
    throw new Error('windowMs must be greater than 0');
  }

  const hitsByKey = new Map<string, number[]>();
  let lastSweep = now();

  // At most once per window, drop keys whose hits are all outside the window.
  function sweep(currentTime: number): void {
    if (currentTime - lastSweep < windowMs) {
      return;
    }
    lastSweep = currentTime;
    for (const [key, hits] of hitsByKey) {
      const newest = hits.at(-1);
      if (newest === undefined || newest <= currentTime - windowMs) {
        hitsByKey.delete(key);
      }
    }
  }

  return {
    hit(key) {
      const currentTime = now();
      sweep(currentTime);

      const windowStart = currentTime - windowMs;
      const recent = (hitsByKey.get(key) ?? []).filter((time) => time > windowStart);

      if (recent.length >= limit) {
        hitsByKey.set(key, recent);
        // The oldest recent hit is the next one to leave the window.
        const oldest = recent[0] ?? currentTime;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - currentTime) / 1000));
        return { allowed: false, retryAfterSeconds };
      }

      recent.push(currentTime);
      hitsByKey.set(key, recent);
      return { allowed: true, retryAfterSeconds: 0 };
    },

    trackedKeys() {
      return hitsByKey.size;
    },
  };
}
