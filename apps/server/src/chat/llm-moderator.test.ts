// The LLM half of chat moderation, with a fake provider: what it asks, how it reads the answer,
// and its daily budget. The whole chain (word list first, timeout, fallback) is in
// moderation.test.ts; the route, as server.ts wires it, in chat.integration.test.ts.
import { describe, expect, it, vi } from 'vitest';
import { createDailyBudget } from '../ai/budget.js';
import { LlmError, type LlmProvider, type LlmRequest } from '../ai/provider.js';
import { createLlmModerator, parseVerdict } from './llm-moderator.js';
import { createModerator } from './moderation.js';

function fakeProvider(reply: (request: LlmRequest) => Promise<string>) {
  const requests: LlmRequest[] = [];
  const signals: AbortSignal[] = [];
  const provider: LlmProvider = {
    complete(request, signal) {
      requests.push(request);
      signals.push(signal);
      return reply(request);
    },
  };
  return { provider, requests, signals };
}

const plenty = () => createDailyBudget({ limit: 100 });

describe('parseVerdict', () => {
  it.each([
    ['ALLOW', 'allow'],
    ['BLOCK', 'block'],
    ['allow', 'allow'],
    ['  Block\n', 'block'],
    ['BLOCK.', 'block'],
    ['"ALLOW"', 'allow'],
    ['**BLOCK**', 'block'],
  ])('reads %j as %s', (reply, verdict) => {
    expect(parseVerdict(reply)).toBe(verdict);
  });

  it.each([[''], ['Maybe'], ['ALLOW BLOCK'], ['I would BLOCK this'], ['BLOCKED'], ['NOT ALLOW']])(
    'refuses %j: not one of the two words',
    (reply) => {
      expect(parseVerdict(reply)).toBeNull();
    },
  );
});

describe('createLlmModerator', () => {
  it('sends the message as the user turn, the rules as the system prompt, at temperature 0, with the signal', async () => {
    const { provider, requests, signals } = fakeProvider(() => Promise.resolve('ALLOW'));
    const moderator = createLlmModerator({ provider, budget: plenty() });
    const controller = new AbortController();

    expect(await moderator.moderate('Kohli is finished, drop him', controller.signal)).toBe(
      'allow',
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.user).toBe('Kohli is finished, drop him');
    expect(requests[0]?.system).toContain('ALLOW');
    expect(requests[0]?.system).toContain('BLOCK');
    expect(requests[0]?.system).not.toContain('Kohli');
    expect(requests[0]?.temperature).toBe(0);
    expect(signals[0]).toBe(controller.signal);
  });

  it('blocks when the LLM says BLOCK', async () => {
    const { provider } = fakeProvider(() => Promise.resolve('BLOCK'));

    expect(await createLlmModerator({ provider, budget: plenty() }).moderate('a threat')).toBe(
      'block',
    );
  });

  it('throws LlmError MALFORMED for any other answer, so the word list decides', async () => {
    const { provider } = fakeProvider(() => Promise.resolve('This message seems fine to me.'));

    await expect(
      createLlmModerator({ provider, budget: plenty() }).moderate('hello'),
    ).rejects.toMatchObject({ name: 'LlmError', code: 'MALFORMED' });
  });

  it('passes a provider failure on unchanged', async () => {
    const failure = new LlmError('HTTP_429', 'The LLM answered HTTP 429');
    const { provider } = fakeProvider(() => Promise.reject(failure));

    await expect(createLlmModerator({ provider, budget: plenty() }).moderate('hello')).rejects.toBe(
      failure,
    );
  });

  it('stops asking once the daily budget is used up: LlmError BUDGET_USED, no call', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve('ALLOW'));
    const moderator = createLlmModerator({ provider, budget: createDailyBudget({ limit: 2 }) });

    await moderator.moderate('one');
    await moderator.moderate('two');
    await expect(moderator.moderate('three')).rejects.toMatchObject({ code: 'BUDGET_USED' });

    expect(requests.map((request) => request.user)).toEqual(['one', 'two']);
  });
});

describe('the whole chain: createModerator({ llm: createLlmModerator(...) })', () => {
  function chain(reply: (request: LlmRequest) => Promise<string>, limit = 100) {
    const fake = fakeProvider(reply);
    const moderator = createModerator({
      llm: createLlmModerator({ provider: fake.provider, budget: createDailyBudget({ limit }) }),
    });
    return { moderator, requests: fake.requests };
  }

  it('blocks a word-list word without asking the LLM or using the budget', async () => {
    const { moderator, requests } = chain(() => Promise.resolve('ALLOW'));

    expect(await moderator.moderate('you bastard')).toBe('block');
    expect(requests).toEqual([]);
  });

  it('blocks what only the LLM sees (the word list passed it)', async () => {
    const { moderator } = chain(() => Promise.resolve('BLOCK'));

    expect(await moderator.moderate('I know where you live')).toBe('block');
  });

  it('allows when the LLM answers something malformed, fails, or the budget is used up', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await chain(() => Promise.resolve('Hmm.')).moderator.moderate('hi')).toBe('allow');
    expect(
      await chain(() => Promise.reject(new LlmError('HTTP_500', 'x'))).moderator.moderate('hi'),
    ).toBe('allow');
    expect(await chain(() => Promise.resolve('BLOCK'), 0).moderator.moderate('hi')).toBe('allow');

    // Only the error type and code are logged, never the message text.
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      'Moderation fell back to the word list: LlmError MALFORMED',
      'Moderation fell back to the word list: LlmError HTTP_500',
      'Moderation fell back to the word list: LlmError BUDGET_USED',
    ]);
    errors.mockRestore();
  });
});
