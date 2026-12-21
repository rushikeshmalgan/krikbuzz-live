// CORS against a real server: the browser on Vercel calls the API on Render, a
// different origin. Clients that send no Origin (curl, test runners) are untouched.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';

const WEB = 'https://krikbuzz.vercel.app';

let server: RunningServer;

beforeEach(async () => {
  const env = { ...TEST_ENV, CORS_ORIGIN: `http://localhost:3000, ${WEB}` };
  server = await startServer({ ...loadConfig(env), port: 0 });
});

afterEach(async () => {
  await server.close();
});

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, init);
}

function preflight(origin: string): Promise<Response> {
  return request('/api/auth/login', {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, authorization',
    },
  });
}

describe('CORS on normal requests', () => {
  it('echoes an allowed origin and exposes Retry-After', async () => {
    const response = await request('/api/health', { headers: { origin: WEB } });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(response.headers.get('vary')).toMatch(/Origin/);
    expect(response.headers.get('access-control-expose-headers')).toBe('Retry-After');
  });

  it('sends no CORS headers to an unknown origin, so the browser blocks the response', async () => {
    const response = await request('/api/health', { headers: { origin: 'https://evil.example' } });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('leaves requests without an Origin header (curl, automated tests) unchanged', async () => {
    const response = await request('/api/health');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"status":"ok"}');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('adds the headers to error responses too, so the web app can read the error', async () => {
    const response = await request('/api/auth/login', {
      method: 'POST',
      headers: { origin: WEB, 'content-type': 'application/json' },
      body: '{}',
    });

    expect(response.status).toBe(400);
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB);
  });
});

describe('CORS preflight (OPTIONS)', () => {
  it('answers 204 and allows POST with Content-Type and Authorization for an allowed origin', async () => {
    const response = await preflight(WEB);

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization',
    );
    expect(response.headers.get('access-control-max-age')).toBe('600');
  });

  it('answers 204 without allow headers for an unknown origin', async () => {
    const response = await preflight('https://evil.example');

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-methods')).toBeNull();
  });

  it('matches the origin exactly (scheme and port count)', async () => {
    const response = await preflight('http://krikbuzz.vercel.app');

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
