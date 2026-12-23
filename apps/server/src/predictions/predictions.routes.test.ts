// POST /api/matches/:id/predictions: the answers given before any database query (auth,
// then the body). The pool connects lazily and points at no real database here.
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

const fan = signAccessToken(
  { id: '00000000-0000-4000-8000-000000000001', role: 'fan' },
  TEST_ENV.JWT_SECRET,
);

async function predict({ token, body }: { token?: string; body?: string } = {}): Promise<{
  status: number;
  body: unknown;
}> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${server.port}/api/matches/demo/predictions`, {
    method: 'POST',
    headers,
    body,
  });
  return { status: response.status, body: await response.json() };
}

describe('POST /api/matches/:id/predictions auth (fan or admin)', () => {
  it('answers 401 UNAUTHORIZED without a token, before looking at the body', async () => {
    const result = await predict({ body: '{}' });

    expect(result).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
    });
  });

  it('answers 401 for an invalid token', async () => {
    const result = await predict({ token: 'not-a-jwt', body: '{}' });

    expect(result.status).toBe(401);
  });
});

describe('POST /api/matches/:id/predictions body', () => {
  const INNINGS = 'innings must be 1 or 2';
  const OVER = 'over must be an integer from 1 to 5';
  const BUCKET = 'bucket must be one of: 0-5, 6-10, 11+';

  it.each([
    ['no body', undefined, 'Request body must be a JSON object'],
    ['an array body', '[1, 3, "0-5"]', 'Request body must be a JSON object'],
    ['a missing innings', '{"over":3,"bucket":"0-5"}', INNINGS],
    ['innings 3', '{"innings":3,"over":3,"bucket":"0-5"}', INNINGS],
    ['innings as a string', '{"innings":"1","over":3,"bucket":"0-5"}', INNINGS],
    ['over 0 (overs are 1-based)', '{"innings":1,"over":0,"bucket":"0-5"}', OVER],
    ['over 6 (5 overs an innings)', '{"innings":1,"over":6,"bucket":"0-5"}', OVER],
    ['a fractional over', '{"innings":1,"over":2.5,"bucket":"0-5"}', OVER],
    ['over as a string', '{"innings":1,"over":"3","bucket":"0-5"}', OVER],
    ['an unknown bucket', '{"innings":1,"over":3,"bucket":"5-10"}', BUCKET],
    ['a missing bucket', '{"innings":1,"over":3}', BUCKET],
  ])('answers 400 VALIDATION_ERROR for %s', async (_label, body, message) => {
    const result = await predict({ token: fan, body });

    expect(result).toEqual({ status: 400, body: { error: { code: 'VALIDATION_ERROR', message } } });
  });
});
