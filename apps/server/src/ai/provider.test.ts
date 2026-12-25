import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorLabel } from '../log.js';
import {
  completeInTime,
  createProvider,
  GEMINI_URL,
  geminiProvider,
  GROQ_URL,
  groqProvider,
  LlmError,
  type LlmProvider,
  type LlmRequest,
} from './provider.js';

const KEY = 'test-key-not-a-real-one';
const request: LlmRequest = {
  system: 'the rules',
  user: 'the question',
  temperature: 0.2,
  maxTokens: 120,
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}

// A fetch that records the request and answers with `reply` (JSON) and `status`.
function fakeFetch(reply: unknown, status = 200): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetchImpl = (input: string | URL | Request, init?: RequestInit) => {
    const body = init?.body;
    sent.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      headers: init?.headers as Record<string, string>,
      body: (typeof body === 'string' ? JSON.parse(body) : {}) as Record<string, unknown>,
      signal: init?.signal,
    });
    return Promise.resolve(new Response(JSON.stringify(reply), { status }));
  };
  return { fetch: fetchImpl, sent };
}

const signal = (): AbortSignal => new AbortController().signal;

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

describe('groqProvider (OpenAI-compatible chat API)', () => {
  const reply = { choices: [{ message: { content: '  India are 45/3.  ' } }] };

  it('posts the system and user messages, the model and the limits, and returns the text', async () => {
    const { fetch, sent } = fakeFetch(reply);

    const text = await groqProvider({ apiKey: KEY, model: 'llama-test' }, fetch).complete(
      request,
      signal(),
    );

    expect(text).toBe('India are 45/3.');
    expect(sent[0]?.url).toBe(GROQ_URL);
    expect(sent[0]?.body).toEqual({
      model: 'llama-test',
      messages: [
        { role: 'system', content: 'the rules' },
        { role: 'user', content: 'the question' },
      ],
      temperature: 0.2,
      max_tokens: 120,
    });
  });

  it('asks for a JSON object when the request says so (JSON mode)', async () => {
    const { fetch, sent } = fakeFetch(reply);

    await groqProvider({ apiKey: KEY, model: 'm' }, fetch).complete(
      { ...request, json: true },
      signal(),
    );

    expect(sent[0]?.body).toMatchObject({
      max_tokens: 120,
      response_format: { type: 'json_object' },
    });
  });

  it('sends the key in the Authorization header, never in the URL', async () => {
    const { fetch, sent } = fakeFetch(reply);

    await groqProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal());

    expect(sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.url).not.toContain(KEY);
  });

  it('passes the caller signal to fetch, so a timeout cancels the request', async () => {
    const { fetch, sent } = fakeFetch(reply);
    const controller = new AbortController();

    await groqProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, controller.signal);

    expect(sent[0]?.signal).toBe(controller.signal);
  });

  it('turns an HTTP error into an LlmError whose label has the status and not the key', async () => {
    const { fetch } = fakeFetch({ error: { message: `bad key ${KEY}` } }, 429);

    const error = await failureOf(
      groqProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal()),
    );

    expect(error).toBeInstanceOf(LlmError);
    expect(errorLabel(error)).toBe('LlmError HTTP_429');
    expect((error as Error).message).not.toContain(KEY);
  });

  it.each([
    ['no choices', { choices: [] }],
    ['empty text', { choices: [{ message: { content: '   ' } }] }],
    ['another shape', { output: 'hello' }],
  ])('rejects a reply with %s as BAD_REPLY', async (_label, body) => {
    const { fetch } = fakeFetch(body);

    const error = await failureOf(
      groqProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal()),
    );

    expect(errorLabel(error)).toBe('LlmError BAD_REPLY');
  });
});

describe('geminiProvider (generateContent)', () => {
  const reply = {
    candidates: [{ content: { parts: [{ text: 'India are ' }, { text: '45/3.' }] } }],
  };

  it('posts the system instruction, the question, the temperature and the length cap, and joins the parts', async () => {
    const { fetch, sent } = fakeFetch(reply);

    const text = await geminiProvider({ apiKey: KEY, model: 'gemini-test' }, fetch).complete(
      request,
      signal(),
    );

    expect(text).toBe('India are 45/3.');
    expect(sent[0]?.url).toBe(`${GEMINI_URL}/gemini-test:generateContent`);
    expect(sent[0]?.body).toEqual({
      systemInstruction: { parts: [{ text: 'the rules' }] },
      contents: [{ role: 'user', parts: [{ text: 'the question' }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 120 },
    });
  });

  // Thinking tokens count against maxOutputTokens: off where the model allows it, as low as it
  // goes elsewhere, with those tokens added to the cap; none for models without thinking.
  it.each([
    ['gemini-2.5-flash', { maxOutputTokens: 120, thinkingConfig: { thinkingBudget: 0 } }],
    ['gemini-2.5-flash-lite', { maxOutputTokens: 120, thinkingConfig: { thinkingBudget: 0 } }],
    ['gemini-2.5-pro', { maxOutputTokens: 248, thinkingConfig: { thinkingBudget: 128 } }],
    ['gemini-3-flash-preview', { maxOutputTokens: 1144, thinkingConfig: { thinkingLevel: 'LOW' } }],
    ['gemini-2.0-flash', { maxOutputTokens: 120 }],
    ['gemini-1.5-flash', { maxOutputTokens: 120 }],
  ])('%s: thinking set to %j', async (model, expected) => {
    const { fetch, sent } = fakeFetch(reply);

    await geminiProvider({ apiKey: KEY, model }, fetch).complete(request, signal());

    expect(sent[0]?.body.generationConfig).toEqual({ temperature: 0.2, ...expected });
  });

  it('asks for JSON when the request says so', async () => {
    const { fetch, sent } = fakeFetch(reply);

    await geminiProvider({ apiKey: KEY, model: 'gemini-2.5-flash' }, fetch).complete(
      { ...request, json: true },
      signal(),
    );

    expect(sent[0]?.body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
    });
  });

  it('sends the key in the x-goog-api-key header, never in the URL', async () => {
    const { fetch, sent } = fakeFetch(reply);

    await geminiProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal());

    expect(sent[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(sent[0]?.url).not.toContain(KEY);
  });

  it('turns an HTTP error into an LlmError with the status', async () => {
    const { fetch } = fakeFetch({}, 503);

    const error = await failureOf(
      geminiProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal()),
    );

    expect(errorLabel(error)).toBe('LlmError HTTP_503');
  });

  it('rejects a reply without text (e.g. blocked by its safety filter) as BAD_REPLY', async () => {
    const { fetch } = fakeFetch({ candidates: [{ content: { parts: [] } }] });

    const error = await failureOf(
      geminiProvider({ apiKey: KEY, model: 'm' }, fetch).complete(request, signal()),
    );

    expect(errorLabel(error)).toBe('LlmError BAD_REPLY');
  });
});

describe('createProvider', () => {
  it('returns null without an LLM configured (no key): the features fall back', () => {
    expect(createProvider(null)).toBeNull();
  });

  it.each([
    ['groq', GROQ_URL],
    ['gemini', `${GEMINI_URL}/m:generateContent`],
  ] as const)('picks %s from LLM_PROVIDER', async (provider, url) => {
    const { fetch, sent } = fakeFetch({
      choices: [{ message: { content: 'ok' } }],
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
    });

    await createProvider({ provider, model: 'm', apiKey: KEY }, fetch)?.complete(request, signal());

    expect(sent[0]?.url).toBe(url);
  });
});

describe('completeInTime', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the text when the provider answers in time', async () => {
    const provider: LlmProvider = { complete: () => Promise.resolve('on time') };

    await expect(completeInTime(provider, request, 1000)).resolves.toBe('on time');
  });

  it('rejects with a TimeoutError after the time limit and aborts the request', async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const provider: LlmProvider = {
      complete: (_request, signal) => {
        seen = signal;
        return new Promise<string>(() => undefined); // never answers
      },
    };

    const answer = completeInTime(provider, request, 3000);
    const failure = failureOf(answer);
    await vi.advanceTimersByTimeAsync(2999);
    expect(seen?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(errorLabel(await failure)).toBe('TimeoutError');
    expect(seen?.aborted).toBe(true);
  });

  it('rejects with an AbortError, and aborts the request, when the caller cancels', async () => {
    let seen: AbortSignal | undefined;
    const provider: LlmProvider = {
      complete: (_request, signal) => {
        seen = signal;
        return new Promise<string>(() => undefined); // never answers
      },
    };
    const cancel = new AbortController();

    const failure = failureOf(completeInTime(provider, request, 60_000, cancel.signal));
    cancel.abort();

    expect(errorLabel(await failure)).toBe('AbortError');
    expect(seen?.aborted).toBe(true);
  });

  it('rejects at once when the caller has already cancelled', async () => {
    const provider: LlmProvider = { complete: () => new Promise<string>(() => undefined) };
    const cancel = new AbortController();
    cancel.abort();

    expect(
      errorLabel(await failureOf(completeInTime(provider, request, 60_000, cancel.signal))),
    ).toBe('AbortError');
  });

  it('passes on the provider failure', async () => {
    const provider: LlmProvider = {
      complete: () => Promise.reject(new LlmError('HTTP_500', 'The LLM answered HTTP 500')),
    };

    expect(errorLabel(await failureOf(completeInTime(provider, request, 1000)))).toBe(
      'LlmError HTTP_500',
    );
  });
});
