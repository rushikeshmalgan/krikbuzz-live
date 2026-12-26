// One limit for every LLM call (25 Dec): AI commentary, Ask and the chat check share
// LLM_MAX_PER_MINUTE calls in any 60 s (default 8) and LLM_DAILY_BUDGET calls per day
// (default 100), so together they stay inside a free quota (Groq's free tier: 10 a minute and
// 100 a day per model). The day is Los Angeles time since 26 Dec, Gemini's quota day.
//
// Commentary may use at most 70% of each, rounded down (5 a minute and 70 a day by default),
// so a fan's question always finds calls left, however busy the match. Ask and the chat check
// have no share of their own: they may use whatever is left, at least the other 30%.
//
// A call counts when it starts, whether or not it succeeds: a failing provider still uses
// quota. When the provider answers 429 anyway (a stricter quota, another app on the same key),
// backOff() stops every call for 60 s, and the features use their fallbacks meanwhile: the
// template line, the answer from the facts, the word list. No call is retried.
//
// In memory, like the rate limiters: a restart starts the counts again.
import { errorLabel } from '../log.js';
import { LlmError, type LlmProvider } from './provider.js';

export type LlmUse = 'commentary' | 'ask' | 'moderation';

export const COMMENTARY_SHARE = 0.7;
export const BACKOFF_MS = 60_000;
const WINDOW_MS = 60_000;
// The quota day's date as YYYY-MM-DD (en-CA writes dates that way); Intl applies summer time.
const QUOTA_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Commentary's share of a limit: 70%, rounded down, so it never gets more than 70% (with 1 a
// minute it gets none, and Ask keeps the one call).
export function commentaryShareOf(limit: number): number {
  return Math.floor(limit * COMMENTARY_SHARE);
}

export interface LlmLimiter {
  // Takes one call for `use`, or returns false and takes nothing.
  take(use: LlmUse): boolean;
  // The provider answered 429: no call of any kind for BACKOFF_MS.
  backOff(): void;
  // Commentary's share of a minute, rounded down: it decides whether every ball can get a
  // line (commentary.ts).
  readonly commentaryPerMinute: number;
}

export function createLlmLimiter({
  perMinute,
  perDay,
  now = Date.now,
}: {
  perMinute: number;
  perDay: number;
  now?: () => number;
}): LlmLimiter {
  const commentaryPerMinute = commentaryShareOf(perMinute);
  const commentaryPerDay = commentaryShareOf(perDay);
  // The calls of the last 60 s, oldest first. Never more than perMinute of them.
  let recent: { at: number; use: LlmUse }[] = [];
  let day = '';
  let usedToday = 0;
  let commentaryToday = 0;
  let pausedUntil = 0;

  return {
    commentaryPerMinute,
    take(use) {
      const time = now();
      if (time < pausedUntil) {
        return false;
      }
      // A sliding window: a call made exactly 60 s ago no longer counts.
      recent = recent.filter((call) => call.at > time - WINDOW_MS);
      // The date in Los Angeles, wherever the server runs: Gemini's free quota resets at
      // midnight Pacific time, so the budget does too (13:30 IST in winter, 12:30 in summer).
      const today = QUOTA_DAY.format(time);
      if (today !== day) {
        day = today;
        usedToday = 0;
        commentaryToday = 0;
      }
      if (recent.length >= perMinute || usedToday >= perDay) {
        return false;
      }
      if (use === 'commentary') {
        const commentaryLastMinute = recent.filter((call) => call.use === 'commentary').length;
        if (commentaryLastMinute >= commentaryPerMinute || commentaryToday >= commentaryPerDay) {
          return false;
        }
        commentaryToday += 1;
      }
      recent.push({ at: time, use });
      usedToday += 1;
      return true;
    },
    backOff() {
      pausedUntil = now() + BACKOFF_MS;
    },
  };
}

// Wraps the provider that every feature uses (server.ts), so a 429 from any of them pauses
// all three. The caller still gets the error and falls back as for any failure.
export function backOffOn429(provider: LlmProvider, limiter: LlmLimiter): LlmProvider {
  return {
    async complete(request, signal) {
      try {
        return await provider.complete(request, signal);
      } catch (error) {
        if (error instanceof LlmError && error.code === 'HTTP_429') {
          limiter.backOff();
          // The type and code only (errorLabel), never a message or a reply.
          console.warn(
            `LLM rate limit (${errorLabel(error)}): no LLM calls for ${BACKOFF_MS / 1000} s`,
          );
        }
        throw error;
      }
    },
  };
}
