import { afterEach, expect, it, vi } from 'vitest';
import type { Session } from './api';
import { askQuestion, questionLength, QUESTION_MAX } from './ask-client';

const session: Session = {
  token: 'fan-token',
  user: { id: 'u1', name: 'Asha', email: 'asha@example.com', role: 'fan' },
};

function respondWith(response: Response | Error) {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test');
  const request = vi.fn<typeof fetch>();
  if (response instanceof Error) request.mockRejectedValue(response);
  else request.mockResolvedValue(response);
  vi.stubGlobal('fetch', request);
  return request;
}

function apiError(status: number, code: string, message: string, headers?: HeadersInit) {
  return Response.json({ error: { code, message } }, { status, headers });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('posts the question with the fan’s token and returns the answer', async () => {
  const request = respondWith(Response.json({ answer: 'Australia are 34/2 after 3.4 overs.' }));
  await expect(askQuestion(session, 'What is the score?')).resolves.toEqual({
    kind: 'answer',
    answer: 'Australia are 34/2 after 3.4 overs.',
  });
  const [url, options] = request.mock.calls[0]!;
  expect(url).toBe('https://api.test/api/matches/demo/ask');
  expect(options?.method).toBe('POST');
  expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fan-token');
  expect(JSON.parse(String(options?.body))).toEqual({ question: 'What is the score?' });
});

it('turns a 429 into a wait of Retry-After seconds', async () => {
  respondWith(apiError(429, 'RATE_LIMITED', 'Too many questions', { 'Retry-After': '37' }));
  await expect(askQuestion(session, 'Run rate?')).resolves.toEqual({ kind: 'wait', seconds: 37 });
});

it('waits a full minute on a 429 without Retry-After (the limit is 5 a minute)', async () => {
  respondWith(apiError(429, 'RATE_LIMITED', 'Too many questions'));
  await expect(askQuestion(session, 'Run rate?')).resolves.toEqual({ kind: 'wait', seconds: 60 });
});

it('reports a 401 as signed out (the account has already been told)', async () => {
  respondWith(apiError(401, 'UNAUTHORIZED', 'Sign in first'));
  await expect(askQuestion(session, 'Target?')).resolves.toEqual({ kind: 'signed-out' });
});

it('shows the server’s reason for a 400', async () => {
  respondWith(apiError(400, 'VALIDATION_ERROR', 'question must be 1–300 characters'));
  await expect(askQuestion(session, 'x')).resolves.toEqual({
    kind: 'error',
    message: 'question must be 1–300 characters',
  });
});

it('gives a plain retry message for a server error or no connection, never internals', async () => {
  const retry = { kind: 'error', message: 'Couldn’t get an answer. Try again.' };
  respondWith(apiError(500, 'INTERNAL', 'Something went wrong'));
  await expect(askQuestion(session, 'Score?')).resolves.toEqual(retry);
  respondWith(new TypeError('Failed to fetch'));
  await expect(askQuestion(session, 'Score?')).resolves.toEqual(retry);
});

it('counts a question as the server does: trimmed, in Unicode characters, at most 300', () => {
  expect(QUESTION_MAX).toBe(300);
  expect(questionLength('  Who has bowled best?  ')).toBe(20);
  expect(questionLength('🏏🏏')).toBe(2);
  expect(questionLength('   ')).toBe(0);
});
