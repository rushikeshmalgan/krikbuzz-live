// The one LLM limit that AI commentary, Ask and the chat check share (limiter.ts), on a clock
// the tests move by hand: the calls allowed in any 60 s and in a day (Los Angeles), commentary's 70%
// share (so Ask and the chat check always find calls left), and the 60 s pause after a 429.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backOffOn429, createLlmLimiter, type LlmLimiter, type LlmUse } from './limiter.js';
import { LlmError, type LlmProvider, type LlmRequest } from './provider.js';

// Epoch milliseconds, moved only by the test.
function clockAt(iso: string) {
  let time = Date.parse(iso);
  return {
    now: () => time,
    set(next: string) {
      time = Date.parse(next);
    },
    advance(ms: number) {
      time += ms;
    },
  };
}

// Asks `count` times; returns how many calls were allowed.
function takeMany(limiter: LlmLimiter, use: LlmUse, count: number): number {
  let allowed = 0;
  for (let i = 0; i < count; i += 1) {
    if (limiter.take(use)) {
      allowed += 1;
    }
  }
  return allowed;
}

const MORNING = '2026-12-25T10:00:00Z';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createLlmLimiter: calls in any 60 s (LLM_MAX_PER_MINUTE)', () => {
  it('allows 8, then refuses until the oldest call is 60 s old: a sliding window, not the clock minute', () => {
    const clock = clockAt('2026-12-25T10:00:30Z');
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clock.now });

    expect(takeMany(limiter, 'ask', 9)).toBe(8);
    // A new clock minute, but the 8 calls are only 31 s old.
    clock.set('2026-12-25T10:01:01Z');
    expect(limiter.take('ask')).toBe(false);
    clock.set('2026-12-25T10:01:29.999Z');
    expect(limiter.take('ask')).toBe(false);
    clock.set('2026-12-25T10:01:30Z');
    expect(takeMany(limiter, 'ask', 9)).toBe(8);
  });

  it('gives commentary at most 70% of them, rounded down (5 of 8): the rest stays for Ask and the chat check', () => {
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clockAt(MORNING).now });

    expect(takeMany(limiter, 'commentary', 8)).toBe(5);
    // The three refused commentary calls used nothing.
    expect(takeMany(limiter, 'ask', 2)).toBe(2);
    expect(takeMany(limiter, 'moderation', 2)).toBe(1);
    expect(limiter.take('ask')).toBe(false);
  });

  it('does not hold Ask and the chat check to the other 30%: with no commentary they may use all 8', () => {
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clockAt(MORNING).now });

    expect(takeMany(limiter, 'ask', 4) + takeMany(limiter, 'moderation', 5)).toBe(8);
  });

  it('with 1 a minute, commentary gets none: rounding never gives it the only call', () => {
    const limiter = createLlmLimiter({ perMinute: 1, perDay: 100, now: clockAt(MORNING).now });

    expect(limiter.take('commentary')).toBe(false);
    expect(limiter.take('ask')).toBe(true);
  });

  it('says how many a minute commentary may make, for the big-moments rule', () => {
    expect(createLlmLimiter({ perMinute: 8, perDay: 100 }).commentaryPerMinute).toBe(5);
    expect(createLlmLimiter({ perMinute: 35, perDay: 100 }).commentaryPerMinute).toBe(24);
  });
});

describe('createLlmLimiter: calls per day, Los Angeles time (LLM_DAILY_BUDGET)', () => {
  it('shares the day the same way: commentary at most 7 of 10, the rest for Ask and the chat check', () => {
    const limiter = createLlmLimiter({ perMinute: 1000, perDay: 10, now: clockAt(MORNING).now });

    expect(takeMany(limiter, 'commentary', 10)).toBe(7);
    expect(takeMany(limiter, 'ask', 2) + takeMany(limiter, 'moderation', 2)).toBe(3);
  });

  it('starts again at midnight in Los Angeles (Gemini’s quota day), not at midnight UTC or in India', () => {
    const clock = clockAt('2026-12-25T23:00:00Z'); // 15:00 on 25 Dec in Los Angeles (PST)
    const limiter = createLlmLimiter({ perMinute: 1000, perDay: 2, now: clock.now });

    expect(takeMany(limiter, 'ask', 3)).toBe(2);
    clock.set('2026-12-26T00:30:00Z'); // a new UTC day, 06:00 on 26 Dec in India
    expect(limiter.take('ask')).toBe(false);
    clock.set('2026-12-26T07:59:59Z'); // 23:59:59 on 25 Dec in Los Angeles
    expect(limiter.take('ask')).toBe(false);
    clock.set('2026-12-26T08:00:00Z'); // midnight in Los Angeles: 13:30 in India
    expect(takeMany(limiter, 'ask', 3)).toBe(2);
  });

  it('follows Los Angeles summer time: midnight there is 07:00 UTC in July (12:30 in India)', () => {
    const clock = clockAt('2027-07-01T06:00:00Z'); // 23:00 on 30 June in Los Angeles (PDT)
    const limiter = createLlmLimiter({ perMinute: 1000, perDay: 1, now: clock.now });

    expect(takeMany(limiter, 'ask', 2)).toBe(1);
    clock.set('2027-07-01T06:59:59Z');
    expect(limiter.take('ask')).toBe(false);
    clock.set('2027-07-01T07:00:00Z');
    expect(limiter.take('ask')).toBe(true);
  });

  it('0 a day: no call of any kind', () => {
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 0, now: clockAt(MORNING).now });

    expect([limiter.take('commentary'), limiter.take('ask'), limiter.take('moderation')]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('createLlmLimiter: backOff()', () => {
  it('refuses every kind of call for 60 s; the refused calls use nothing', () => {
    const clock = clockAt(MORNING);
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clock.now });

    limiter.backOff();

    expect([limiter.take('commentary'), limiter.take('ask'), limiter.take('moderation')]).toEqual([
      false,
      false,
      false,
    ]);
    clock.advance(59_999);
    expect(limiter.take('ask')).toBe(false);
    clock.advance(1);
    expect(takeMany(limiter, 'ask', 9)).toBe(8);
  });
});

describe('backOffOn429', () => {
  const request: LlmRequest = { system: 'rules', user: 'question', temperature: 0, maxTokens: 5 };

  function failingWith(error: Error): { provider: LlmProvider; calls: () => number } {
    let calls = 0;
    return {
      provider: {
        complete: () => {
          calls += 1;
          return Promise.reject(error);
        },
      },
      calls: () => calls,
    };
  }

  it('a 429 from the provider pauses every LLM call for 60 s, with no retry; the caller still gets the error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const clock = clockAt(MORNING);
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clock.now });
    const failure = new LlmError('HTTP_429', 'The LLM answered HTTP 429');
    const { provider, calls } = failingWith(failure);

    await expect(
      backOffOn429(provider, limiter).complete(request, new AbortController().signal),
    ).rejects.toBe(failure);

    expect(calls()).toBe(1);
    expect(limiter.take('ask')).toBe(false);
    // One line, with the error's type and code only.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('LlmError HTTP_429');
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(failure.message);
    clock.advance(60_000);
    expect(limiter.take('ask')).toBe(true);
  });

  it('does not pause for other failures: an HTTP 500, a timeout', async () => {
    const limiter = createLlmLimiter({ perMinute: 8, perDay: 100, now: clockAt(MORNING).now });
    const timeout = new Error('The LLM did not answer within 3000 ms');
    timeout.name = 'TimeoutError';

    for (const failure of [new LlmError('HTTP_500', 'The LLM answered HTTP 500'), timeout]) {
      const { provider } = failingWith(failure);
      await expect(
        backOffOn429(provider, limiter).complete(request, new AbortController().signal),
      ).rejects.toBe(failure);
    }

    expect(limiter.take('ask')).toBe(true);
  });
});
