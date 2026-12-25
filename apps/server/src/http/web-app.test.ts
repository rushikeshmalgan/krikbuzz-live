// The web app's static export served on the API's own origin, so one link has the app, the API
// and the WebSocket. A fake export in a temp folder, mounted by createApp after the API.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createModerator } from '../chat/moderation.js';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { createHub } from '../realtime/hub.js';
import { TEST_ENV } from '../testing/env.js';
import { findWebDir } from './web-app.js';

const INDEX = '<!DOCTYPE html><html><body>Krikbuzz Live app</body></html>';
const ROUTE_NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Route not found' } };

let webDir: string;
let pool: Pool;
const servers: Server[] = [];

beforeAll(() => {
  webDir = mkdtempSync(join(tmpdir(), 'krikbuzz-web-'));
  writeFileSync(join(webDir, 'index.html'), INDEX);
  writeFileSync(join(webDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  mkdirSync(join(webDir, '_next', 'static', 'chunks'), { recursive: true });
  writeFileSync(join(webDir, '_next', 'static', 'chunks', 'app-3f9a.js'), 'console.log(1);');
  pool = createPool(loadConfig(TEST_ENV).databaseUrl); // connects lazily: no query runs here
});

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await pool.end();
  rmSync(webDir, { recursive: true, force: true });
});

// Starts createApp on a free port, with or without a web export, and returns its base URL.
async function start(dir: string | null): Promise<string> {
  const app = createApp({
    config: loadConfig(TEST_ENV),
    pool,
    hub: createHub(),
    moderator: createModerator(),
    webDir: dir,
  });
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('with the web export', () => {
  let base: string;

  beforeAll(async () => {
    base = await start(webDir);
  });

  it('serves the app at /, checked again on every visit (no-cache)', async () => {
    const response = await fetch(`${base}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/html/);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toBe(INDEX);
  });

  it('serves a hashed build file with a year-long immutable cache', async () => {
    const response = await fetch(`${base}/_next/static/chunks/app-3f9a.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/javascript/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await response.text()).toBe('console.log(1);');
  });

  it('serves other files without the long cache: a new build may change them under the same name', async () => {
    const response = await fetch(`${base}/icon.svg`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  it('answers any other page path with the app, so a reload or a shared link still opens it', async () => {
    const response = await fetch(`${base}/match/demo`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(await response.text()).toBe(INDEX);
  });

  it('keeps the API first: /api/health is still JSON', async () => {
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('keeps unknown /api paths a JSON 404, never the app', async () => {
    for (const path of ['/api', '/api/nope', '/api/matches/demo/nope']) {
      const response = await fetch(`${base}${path}`);
      expect({ path, status: response.status, body: await response.json() }).toEqual({
        path,
        status: 404,
        body: ROUTE_NOT_FOUND,
      });
    }
  });

  it('gives a missing file a JSON 404, not the app (a stale page asking for an old chunk)', async () => {
    for (const path of ['/_next/static/chunks/gone-1a2b.js', '/missing.png']) {
      const response = await fetch(`${base}${path}`);
      expect({ path, status: response.status, body: await response.json() }).toEqual({
        path,
        status: 404,
        body: ROUTE_NOT_FOUND,
      });
    }
  });

  it('answers only GET and HEAD with the app: a POST to a page path is a JSON 404', async () => {
    const response = await fetch(`${base}/match/demo`, { method: 'POST' });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(ROUTE_NOT_FOUND);
  });
});

describe('without the web export', () => {
  it('answers / with the JSON 404, as before', async () => {
    const base = await start(null);
    const response = await fetch(`${base}/`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(ROUTE_NOT_FOUND);
  });
});

describe('findWebDir', () => {
  it('returns the folder when it holds an index.html', () => {
    expect(findWebDir(webDir)).toBe(webDir);
  });

  it('returns null when the folder or its index.html is missing (local dev, tests, a build without the web app)', () => {
    expect(findWebDir(join(webDir, 'nope'))).toBeNull();
    expect(findWebDir(join(webDir, '_next'))).toBeNull();
  });
});
