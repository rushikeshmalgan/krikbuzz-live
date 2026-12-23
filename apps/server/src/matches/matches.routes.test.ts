// Matches routes that answer before any database query: auth on /simulate and
// validation of `since` and the simulate body. (The pool connects lazily.)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';

let server: RunningServer;

beforeEach(async () => {
  server = await startServer({ ...loadConfig(TEST_ENV), port: 0 });
});

afterEach(async () => {
  await server.close();
});

const USER_ID = '00000000-0000-4000-8000-000000000001';
const tokenFor = (role: 'fan' | 'admin'): string =>
  signAccessToken({ id: USER_ID, role }, TEST_ENV.JWT_SECRET);

async function request(
  method: 'GET' | 'POST',
  path: string,
  { token, body }: { token?: string; body?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers, body });
  return { status: response.status, body: await response.json() };
}

describe('POST /api/matches/:id/simulate auth (admin only)', () => {
  it('answers 401 UNAUTHORIZED without a token', async () => {
    const result = await request('POST', '/api/matches/demo/simulate');

    expect(result).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
    });
  });

  it('answers 401 for an invalid token', async () => {
    const result = await request('POST', '/api/matches/demo/simulate', { token: 'not-a-jwt' });

    expect(result.status).toBe(401);
  });

  it('answers 403 FORBIDDEN for a fan', async () => {
    const result = await request('POST', '/api/matches/demo/simulate', { token: tokenFor('fan') });

    expect(result).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Admin access required' } },
    });
  });
});

describe('POST /api/matches/:id/simulate body', () => {
  it.each([
    ['an unknown action', '{"action":"pause"}', 'action must be one of: start, stop, reset'],
    ['a non-string action', '{"action":1}', 'action must be one of: start, stop, reset'],
    ['an array body', '["start"]', 'Request body must be a JSON object'],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, body, message) => {
    const result = await request('POST', '/api/matches/demo/simulate', {
      token: tokenFor('admin'),
      body,
    });

    expect(result).toEqual({ status: 400, body: { error: { code: 'VALIDATION_ERROR', message } } });
  });
});

describe('GET /api/matches/:id/balls?since=', () => {
  it.each([
    ['letters', 'abc'],
    ['a negative number', '-1'],
    ['a decimal', '1.5'],
    ['an exponent', '1e3'],
    ['an empty value', ''],
    ['a number too large to be exact in JSON (16+ digits)', '9007199254740993'],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, since) => {
    const result = await request('GET', `/api/matches/demo/balls?since=${since}`);

    expect(result).toEqual({
      status: 400,
      body: {
        error: { code: 'VALIDATION_ERROR', message: 'since must be a non-negative integer' },
      },
    });
  });

  it('answers 400 when since is given twice', async () => {
    const result = await request('GET', '/api/matches/demo/balls?since=1&since=2');

    expect(result.status).toBe(400);
  });
});
