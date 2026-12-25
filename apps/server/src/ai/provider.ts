// The LLM behind AI commentary (T-014) and Ask (T-015), behind one interface: the features
// never know which provider answers, and tests pass a fake. LLM_PROVIDER picks one of two:
// Groq, through its OpenAI-compatible chat API, or Gemini (generateContent). Plain fetch, no
// SDK. The key goes in a header, never in the URL: URLs end up in error messages and logs.
import { z } from 'zod';
import type { LlmConfig } from '../config.js';

export interface LlmRequest {
  // The rules and the facts.
  system: string;
  // What to answer: the fan's question, or the ball to describe.
  user: string;
  temperature: number;
  // A cap on the reply's length, in tokens. Gemini's "thinking" counts against the cap, so
  // geminiThinking turns thinking off or down and adds what it may use (below).
  maxTokens: number;
  // Ask for a JSON object (commentary's batches): Groq's JSON mode, Gemini's JSON MIME type.
  // The caller still parses and checks the reply.
  json?: boolean;
}

export interface LlmProvider {
  // The model's text. Rejects on any failure: an HTTP error, a reply without text, or the
  // signal aborting (the caller's timeout), which also cancels the request.
  complete(request: LlmRequest, signal: AbortSignal): Promise<string>;
}

// A failed call. errorLabel logs its name and code ("LlmError HTTP_429"); the message never
// holds the key or the reply body.
export class LlmError extends Error {
  override name = 'LlmError';

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

async function postJson(
  fetchImpl: Fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    // The body is not read: it could echo the request.
    throw new LlmError(`HTTP_${response.status}`, `The LLM answered HTTP ${response.status}`);
  }
  return response.json();
}

// The reply must have this shape and some text; anything else is a BAD_REPLY.
function textFrom<T>(schema: z.ZodType<T>, reply: unknown, pick: (parsed: T) => string): string {
  const parsed = schema.safeParse(reply);
  const text = parsed.success ? pick(parsed.data).trim() : '';
  if (text === '') {
    throw new LlmError('BAD_REPLY', 'The LLM reply had no text');
  }
  return text;
}

const groqReply = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

export function groqProvider(
  { apiKey, model }: { apiKey: string; model: string },
  fetchImpl: Fetch = fetch,
): LlmProvider {
  return {
    async complete({ system, user, temperature, maxTokens, json = false }, signal) {
      const reply = await postJson(
        fetchImpl,
        GROQ_URL,
        { authorization: `Bearer ${apiKey}` },
        {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          temperature,
          max_tokens: maxTokens,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        },
        signal,
      );
      return textFrom(groqReply, reply, (parsed) => parsed.choices[0]?.message.content ?? '');
    },
  };
}

const geminiReply = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
      }),
    )
    .min(1),
});

export interface GeminiThinking {
  // generationConfig.thinkingConfig; null for models that don't think (sending one is an error).
  config: { thinkingBudget: number } | { thinkingLevel: 'LOW' } | null;
  // Tokens added to maxOutputTokens for the thinking, which counts against it.
  extraTokens: number;
}

// The least thinking each Gemini family allows (Google's docs, 25 Dec 2026): 2.5 Flash and
// Flash-Lite turn it off with a budget of 0; 2.5 Pro's lowest budget is 128; Gemini 3 and later
// take a level, and LOW is the lowest every model of theirs supports. 1024 tokens of room for
// LOW is a margin, not a measurement. Older models (1.5, 2.0) don't think.
export function geminiThinking(model: string): GeminiThinking {
  if (/^gemini-2\.5-flash/.test(model)) {
    return { config: { thinkingBudget: 0 }, extraTokens: 0 };
  }
  if (/^gemini-2\.5-pro/.test(model)) {
    return { config: { thinkingBudget: 128 }, extraTokens: 128 };
  }
  const major = Number(/^gemini-(\d+)/.exec(model)?.[1] ?? 0);
  if (major >= 3) {
    return { config: { thinkingLevel: 'LOW' }, extraTokens: 1024 };
  }
  return { config: null, extraTokens: 0 };
}

export function geminiProvider(
  { apiKey, model }: { apiKey: string; model: string },
  fetchImpl: Fetch = fetch,
): LlmProvider {
  const thinking = geminiThinking(model);
  return {
    async complete({ system, user, temperature, maxTokens, json = false }, signal) {
      const reply = await postJson(
        fetchImpl,
        `${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`,
        { 'x-goog-api-key': apiKey },
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens + thinking.extraTokens,
            ...(thinking.config === null ? {} : { thinkingConfig: thinking.config }),
            ...(json ? { responseMimeType: 'application/json' } : {}),
          },
        },
        signal,
      );
      return textFrom(geminiReply, reply, (parsed) =>
        (parsed.candidates[0]?.content.parts ?? []).map((part) => part.text ?? '').join(''),
      );
    },
  };
}

// null when no LLM is configured (no LLM_API_KEY): the features use their fallbacks.
export function createProvider(
  config: LlmConfig | null,
  fetchImpl: Fetch = fetch,
): LlmProvider | null {
  if (config === null) {
    return null;
  }
  return config.provider === 'groq'
    ? groqProvider(config, fetchImpl)
    : geminiProvider(config, fetchImpl);
}

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

// Runs one call with a time limit. After timeoutMs the request is aborted and this rejects
// with a TimeoutError, whatever the provider does next. `cancel` (optional) does the same at
// once with an AbortError: commentary cancels its calls when the server shuts down.
export async function completeInTime(
  provider: LlmProvider,
  request: LlmRequest,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onCancel: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    const stop = (error: Error): void => {
      controller.abort(error);
      reject(error);
    };
    timer = setTimeout(() => {
      stop(namedError('TimeoutError', `The LLM did not answer within ${timeoutMs} ms`));
    }, timeoutMs);
    onCancel = () => {
      stop(namedError('AbortError', 'The LLM call was cancelled'));
    };
    if (cancel?.aborted === true) {
      onCancel();
    } else {
      cancel?.addEventListener('abort', onCancel, { once: true });
    }
  });
  try {
    // Promise.race also takes care of a late rejection from the losing promise.
    return await Promise.race([provider.complete(request, controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    if (onCancel !== undefined) {
      cancel?.removeEventListener('abort', onCancel);
    }
  }
}
