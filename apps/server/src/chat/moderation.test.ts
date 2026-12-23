import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModerator, LLM_TIMEOUT_MS, type Moderator, type Verdict } from './moderation.js';

// An LLM moderator the test controls: it records what it was asked and with which signal.
function fakeLlm(answer: () => Promise<Verdict>): {
  llm: Moderator;
  asked: string[];
  signals: (AbortSignal | undefined)[];
} {
  const asked: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const llm: Moderator = {
    moderate(text, signal) {
      asked.push(text);
      signals.push(signal);
      return answer();
    },
  };
  return { llm, asked, signals };
}

// An LLM that never answers.
const hangs = (): Promise<Verdict> =>
  new Promise<Verdict>(() => {
    // never settles
  });

describe('createModerator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('with no LLM (until T-013), uses the word list alone', async () => {
    const moderator = createModerator();

    await expect(moderator.moderate('What a shot!')).resolves.toBe('allow');
    await expect(moderator.moderate('you bitch')).resolves.toBe('block');
  });

  it('blocks a word-list word at once, without asking the LLM', async () => {
    const { llm, asked } = fakeLlm(hangs);

    await expect(createModerator({ llm }).moderate('you bitch')).resolves.toBe('block');
    expect(asked).toEqual([]);
  });

  it.each(['allow', 'block'] as const)(
    'asks the LLM about text the word list passed, and uses its answer (%s)',
    async (verdict) => {
      const { llm, asked } = fakeLlm(() => Promise.resolve(verdict));

      await expect(createModerator({ llm }).moderate('What a shot!')).resolves.toBe(verdict);
      expect(asked).toEqual(['What a shot!']);
    },
  );

  it('stops waiting for a slow LLM after the timeout, cancels it and lets the word list decide', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { llm, signals } = fakeLlm(hangs);
    let settled = false;
    const verdict = createModerator({ llm }).moderate('What a shot!');
    void verdict.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(LLM_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(verdict).resolves.toBe('allow');
    expect(signals[0]?.aborted).toBe(true);
    expect(log).toHaveBeenCalledWith('Moderation fell back to the word list: TimeoutError');
  });

  it('lets the word list decide at once when the LLM fails, logging only the error type and code', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:443'), {
      code: 'ECONNREFUSED',
    });
    const { llm } = fakeLlm(() => Promise.reject(failure));

    await expect(createModerator({ llm }).moderate('What a shot!')).resolves.toBe('allow');
    expect(log).toHaveBeenCalledWith('Moderation fell back to the word list: Error ECONNREFUSED');
  });

  it('lets the word list decide when the LLM moderator throws instead of rejecting', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const llm: Moderator = {
      moderate() {
        throw new TypeError('not a promise');
      },
    };

    await expect(createModerator({ llm }).moderate('What a shot!')).resolves.toBe('allow');
  });

  it('takes another timeout, and leaves no timer behind once the LLM has answered', async () => {
    const { llm } = fakeLlm(() => Promise.resolve('allow'));

    await expect(createModerator({ llm, timeoutMs: 50 }).moderate('What a shot!')).resolves.toBe(
      'allow',
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
