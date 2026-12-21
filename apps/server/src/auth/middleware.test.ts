// Contract tests for requireAuth and requireAdmin (T-003).
//
// Tokens are built by hand with node:crypto (HS256 = HMAC-SHA256 over "header.payload"),
// so these tests don't depend on which JWT library the implementation uses.
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireAdmin, requireAuth } from './middleware.js';

const SECRET = 'test-secret-that-is-at-least-32-characters';
const USER_ID = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

function base64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function makeToken(
  payload: Record<string, unknown>,
  { secret = SECRET, alg = 'HS256' }: { secret?: string; alg?: string } = {},
): string {
  const header = base64url(JSON.stringify({ alg, typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const signature =
    alg === 'none'
      ? ''
      : createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function validPayload(role: string): Record<string, unknown> {
  return { sub: USER_ID, role, iat: nowSeconds(), exp: nowSeconds() + 3600 };
}

const fanToken = makeToken(validPayload('fan'));
const adminToken = makeToken(validPayload('admin'));

// A minimal stand-in for the real T-003 error middleware: it turns an error passed
// to next() into the API error shape, using the error's `status` and `code`.
const testErrorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const { status, code, message } = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  res.status(typeof status === 'number' ? status : 500).json({
    error: {
      code: typeof code === 'string' ? code : 'INTERNAL',
      message: typeof message === 'string' ? message : '',
    },
  });
};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.get('/me', requireAuth(SECRET), (req, res) => {
    res.json({ user: req.user });
  });
  app.get('/admin', requireAuth(SECRET), requireAdmin, (req, res) => {
    res.json({ user: req.user });
  });
  // requireAdmin used without requireAuth in front of it (a wiring mistake).
  app.get('/admin-only', requireAdmin, (_req, res) => {
    res.json({ ok: true });
  });
  app.use(testErrorHandler);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function get(
  path: string,
  authorization?: string,
): Promise<{
  status: number;
  body: { user?: unknown; error?: { code: string; message: string } };
}> {
  const headers: Record<string, string> = authorization === undefined ? {} : { authorization };
  const response = await fetch(`${baseUrl}${path}`, { headers });
  return { status: response.status, body: (await response.json()) as never };
}

async function expectError(
  path: string,
  authorization: string | undefined,
  status: number,
  code: string,
): Promise<void> {
  const { status: actual, body } = await get(path, authorization);
  expect(actual).toBe(status);
  expect(body.error?.code).toBe(code);
  expect(body.error?.message).toEqual(expect.any(String));
  expect(body.error?.message).not.toBe('');
}

describe('requireAuth', () => {
  it('accepts a valid fan token and sets req.user to exactly { id, role }', async () => {
    const { status, body } = await get('/me', `Bearer ${fanToken}`);

    expect(status).toBe(200);
    expect(body.user).toEqual({ id: USER_ID, role: 'fan' });
  });

  it('accepts a valid admin token', async () => {
    const { status, body } = await get('/me', `Bearer ${adminToken}`);

    expect(status).toBe(200);
    expect(body.user).toEqual({ id: USER_ID, role: 'admin' });
  });

  it('accepts the scheme in any case ("bearer"), as HTTP auth schemes are case-insensitive', async () => {
    const { status } = await get('/me', `bearer ${fanToken}`);

    expect(status).toBe(200);
  });

  it.each([
    ['no Authorization header', undefined],
    ['an empty header', ''],
    ['another scheme', `Basic ${fanToken}`],
    ['the scheme with no token', 'Bearer'],
    ['the scheme and a blank token', 'Bearer   '],
    ['a token that is not a JWT', 'Bearer not-a-jwt'],
    [
      'a JWT signed with a different secret',
      `Bearer ${makeToken(validPayload('fan'), { secret: 'another-secret-that-is-32-characters-long' })}`,
    ],
    [
      'an expired token',
      `Bearer ${makeToken({ sub: USER_ID, role: 'fan', iat: nowSeconds() - 7200, exp: nowSeconds() - 3600 })}`,
    ],
    [
      'an unsigned token (alg "none")',
      `Bearer ${makeToken(validPayload('admin'), { alg: 'none' })}`,
    ],
    [
      'a token without exp (tokens must expire)',
      `Bearer ${makeToken({ sub: USER_ID, role: 'fan', iat: nowSeconds() })}`,
    ],
    [
      'a token without sub',
      `Bearer ${makeToken({ role: 'fan', iat: nowSeconds(), exp: nowSeconds() + 3600 })}`,
    ],
    ['a token with an unknown role', `Bearer ${makeToken(validPayload('superuser'))}`],
  ])('rejects %s with 401 UNAUTHORIZED', async (_label, authorization) => {
    await expectError('/me', authorization, 401, 'UNAUTHORIZED');
  });

  it('rejects a token whose payload was edited (fan changed to admin) with 401', async () => {
    const [header, , signature] = fanToken.split('.');
    const forged = `${header}.${base64url(JSON.stringify(validPayload('admin')))}.${signature}`;

    await expectError('/me', `Bearer ${forged}`, 401, 'UNAUTHORIZED');
  });
});

describe('requireAdmin', () => {
  it('lets an admin through', async () => {
    const { status, body } = await get('/admin', `Bearer ${adminToken}`);

    expect(status).toBe(200);
    expect(body.user).toEqual({ id: USER_ID, role: 'admin' });
  });

  it('rejects a fan with 403 FORBIDDEN', async () => {
    await expectError('/admin', `Bearer ${fanToken}`, 403, 'FORBIDDEN');
  });

  it('rejects a request with no token with 401 (requireAuth runs first)', async () => {
    await expectError('/admin', undefined, 401, 'UNAUTHORIZED');
  });

  it('rejects with 401 when used without requireAuth (no req.user)', async () => {
    await expectError('/admin-only', `Bearer ${adminToken}`, 401, 'UNAUTHORIZED');
  });
});
