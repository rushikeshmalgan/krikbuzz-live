// Auth route behaviour that needs no database: validation, the error shape and the
// per-IP rate limit. (The limiter runs before validation and before any query.)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';

let server: RunningServer;

// The limit is set explicitly (the default is 120), so the tests below can reach it quickly.
const RATE_LIMITED_ENV = { ...TEST_ENV, AUTH_RATE_LIMIT_MAX: '10' };

// A fresh server per test means a fresh rate limiter per test.
beforeEach(async () => {
  server = await startServer({ ...loadConfig(RATE_LIMITED_ENV), port: 0 });
});

afterEach(async () => {
  await server.close();
});

interface ApiResult {
  status: number;
  retryAfter: string | null;
  body: { error?: { code: string; message: string } };
}

async function post(
  path: string,
  body: string | undefined,
  { forwardedFor, json = true }: { forwardedFor?: string; json?: boolean } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (json) {
    headers['content-type'] = 'application/json';
  }
  if (forwardedFor !== undefined) {
    headers['x-forwarded-for'] = forwardedFor;
  }
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers,
    body,
  });
  return {
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    body: (await response.json()) as ApiResult['body'],
  };
}

const valid = { email: 'asha@example.com', password: 'correct-horse', name: 'Asha' };

describe('POST /api/auth/signup validation', () => {
  it.each([
    ['a missing email', { ...valid, email: undefined }, 'Email is required'],
    [
      'an invalid email',
      { ...valid, email: 'not-an-email' },
      'Email must be a valid email address',
    ],
    ['a missing password', { ...valid, password: undefined }, 'Password is required'],
    [
      'a 7-character password',
      { ...valid, password: 'short12' },
      'Password must be at least 8 characters',
    ],
    [
      'a password over 72 bytes (37 × "é" = 74 bytes)',
      { ...valid, password: 'é'.repeat(37) },
      'Password must be at most 72 bytes',
    ],
    ['a missing name', { ...valid, name: undefined }, 'Name is required'],
    ['a blank name', { ...valid, name: '   ' }, 'Name must be 1–50 characters'],
    ['a 51-character name', { ...valid, name: 'x'.repeat(51) }, 'Name must be 1–50 characters'],
    ['a number as the name', { ...valid, name: 42 }, 'Name is required'],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, body, message) => {
    const result = await post('/api/auth/signup', JSON.stringify(body));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: { code: 'VALIDATION_ERROR', message } });
  });

  it('answers 400 for a body that is not valid JSON', async () => {
    const result = await post('/api/auth/signup', '{"email":');

    expect(result.status).toBe(400);
    expect(result.body.error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Request body must be valid JSON',
    });
  });

  it('answers 400 when there is no JSON body at all', async () => {
    const result = await post('/api/auth/signup', undefined, { json: false });

    expect(result.status).toBe(400);
    expect(result.body.error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Request body must be a JSON object',
    });
  });
});

// Names are shown to every fan (chat, leaderboard), so the chat word list applies to them too.
// This server's database doesn't exist: a 422 here also shows the name is checked before any
// query (a query would fail with 500).
describe('POST /api/auth/signup: a name with a blocked word', () => {
  const NAME_BLOCKED = {
    error: { code: 'NAME_BLOCKED', message: 'That name isn’t allowed. Please pick another.' },
  };

  it.each([
    ['a blocked word', 'Big Asshole'],
    ['a look-alike', 'r3tard'],
    ['a blocked start of a word', 'Fuckface'],
    ['a blocked word in capitals and accents', 'BÁSTARD'],
  ])('answers 422 NAME_BLOCKED for %s', async (_label, name) => {
    const result = await post('/api/auth/signup', JSON.stringify({ ...valid, name }));

    expect(result.status).toBe(422);
    expect(result.body).toEqual(NAME_BLOCKED);
  });

  it('checks the rest of the body first: a bad email with a blocked name is still 400', async () => {
    const result = await post(
      '/api/auth/signup',
      JSON.stringify({ ...valid, email: 'not-an-email', name: 'Big Asshole' }),
    );

    expect(result.status).toBe(400);
    expect(result.body.error?.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/auth/login validation', () => {
  it.each([
    ['a missing email', { password: 'whatever1' }, 'Email is required'],
    ['a missing password', { email: 'asha@example.com' }, 'Password is required'],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, body, message) => {
    const result = await post('/api/auth/login', JSON.stringify(body));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: { code: 'VALIDATION_ERROR', message } });
  });
});

describe('auth rate limit (AUTH_RATE_LIMIT_MAX=10): per IP, shared by signup and login', () => {
  it('refuses the 11th request with 429 RATE_LIMITED and a Retry-After header', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const path = i % 2 === 0 ? '/api/auth/signup' : '/api/auth/login';
      statuses.push((await post(path, '{}', { forwardedFor: '203.0.113.7' })).status);
    }

    const eleventh = await post('/api/auth/login', '{}', { forwardedFor: '203.0.113.7' });

    expect(statuses).toEqual(Array(10).fill(400));
    expect(eleventh.status).toBe(429);
    expect(eleventh.body).toEqual({
      error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
    });
    expect(Number(eleventh.retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(eleventh.retryAfter)).toBeLessThanOrEqual(60);
  });

  it('counts each client IP separately (trust proxy reads X-Forwarded-For)', async () => {
    for (let i = 0; i < 11; i += 1) {
      await post('/api/auth/signup', '{}', { forwardedFor: '203.0.113.7' });
    }

    const otherClient = await post('/api/auth/signup', '{}', { forwardedFor: '198.51.100.4' });

    expect(otherClient.status).toBe(400); // validated normally, not rate limited
  });

  it('cannot be dodged by adding fake addresses to X-Forwarded-For (only one proxy hop is trusted)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      // A client can write anything at the front; the proxy appends the real address last.
      const result = await post('/api/auth/signup', '{}', {
        forwardedFor: `10.0.0.${i}, 203.0.113.7`,
      });
      statuses.push(result.status);
    }

    expect(statuses.at(-1)).toBe(429);
  });
});

describe('auth rate limit settings from the environment', () => {
  // Replaces the default server from beforeEach with one built from these variables.
  async function restartWith(env: Record<string, string>): Promise<void> {
    await server.close();
    server = await startServer({ ...loadConfig({ ...RATE_LIMITED_ENV, ...env }), port: 0 });
  }

  it('uses AUTH_RATE_LIMIT_MAX as the per-minute limit', async () => {
    await restartWith({ AUTH_RATE_LIMIT_MAX: '3' });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push((await post('/api/auth/login', '{}', { forwardedFor: '203.0.113.7' })).status);
    }

    expect(statuses).toEqual([400, 400, 400, 429]);
  });

  it('with TRUST_PROXY_HOPS=2, takes the client IP two entries back and ignores anything in front', async () => {
    await restartWith({ AUTH_RATE_LIMIT_MAX: '3', TRUST_PROXY_HOPS: '2' });
    // "<written by the client>, <client IP added by proxy 1>, <proxy 1 added by proxy 2>"
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const forwardedFor = `10.0.0.${i}, 203.0.113.7, 198.51.100.1`;
      statuses.push((await post('/api/auth/login', '{}', { forwardedFor })).status);
    }
    const otherClient = await post('/api/auth/login', '{}', {
      forwardedFor: '203.0.113.99, 198.51.100.1',
    });

    expect(statuses).toEqual([400, 400, 400, 429]);
    expect(otherClient.status).toBe(400); // same proxy, different client: its own bucket
  });
});
