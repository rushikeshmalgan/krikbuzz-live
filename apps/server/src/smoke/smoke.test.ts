// The smoke check that runs against the live deploy. Argument parsing needs nothing;
// full runs use a local server on the local test database (TEST_DATABASE_URL), never Supabase.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { parseSmokeArgs, runSmoke, type CheckResult, type SmokeOptions } from './smoke.js';

describe('parseSmokeArgs', () => {
  it('takes the base URL and drops a trailing slash', () => {
    expect(parseSmokeArgs(['https://api.example.com/'])).toEqual({
      baseUrl: 'https://api.example.com',
    });
  });

  it('reads --origin and --rate-limit', () => {
    expect(
      parseSmokeArgs([
        'https://api.example.com',
        '--origin',
        'https://web.example.com',
        '--rate-limit',
        '120',
      ]),
    ).toEqual({
      baseUrl: 'https://api.example.com',
      origin: 'https://web.example.com',
      rateLimit: 120,
    });
  });

  it.each([
    ['no URL', []],
    ['a URL that is not http(s)', ['ftp://api.example.com']],
    ['a URL with a path', ['https://api.example.com/api']],
    ['a rate limit that is not a positive integer', ['https://a.example.com', '--rate-limit', '0']],
    [
      'a rate limit below the 3 requests the basic checks use',
      ['https://a.example.com', '--rate-limit', '3'],
    ],
    ['an unknown flag', ['https://a.example.com', '--force']],
  ])('rejects %s with a usage message', (_label, argv) => {
    expect(() => parseSmokeArgs(argv)).toThrow(/Usage/);
  });
});

const testUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(testUrl === undefined || testUrl === '')('runSmoke (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  let server: RunningServer | undefined;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
    pool = createPool(testUrl ?? '');
    await resetTestDatabase(pool);
    await runMigrations(pool);
  });

  // A healthy server has the demo match: the WebSocket checks connect to it.
  beforeEach(async () => {
    await pool.query(
      "INSERT INTO matches (id, team_a, team_b) VALUES ('demo', 'A', 'B') ON CONFLICT (id) DO NOTHING",
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function serve(env: Record<string, string> = {}): Promise<string> {
    const config = loadConfig({ ...TEST_ENV, ...env });
    server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
    return `http://127.0.0.1:${server.port}`;
  }

  function failures(results: CheckResult[]): CheckResult[] {
    return results.filter((result) => !result.ok);
  }

  // A shorter hold than the live default (2 s), so the checks that pass (they wait out the
  // whole hold) stay quick.
  function smoke(options: SmokeOptions): Promise<CheckResult[]> {
    return runSmoke({ wsHoldMs: 500, ...options });
  }

  it('passes every basic check against a healthy server', async () => {
    const baseUrl = await serve();

    const results = await smoke({ baseUrl, origin: 'http://localhost:3000' });

    expect(failures(results)).toEqual([]);
    expect(results.map((result) => result.name)).toEqual([
      'health',
      'signup',
      'login',
      'duplicate signup',
      'websocket, no Origin',
      'websocket, unknown Origin',
      'CORS preflight',
    ]);
    expect(results.find((result) => result.name === 'websocket, no Origin')?.detail).toMatch(
      /^opened in \d+ ms, still open after 0\.5 s/,
    );
  });

  // Here a long hold costs nothing: each check ends as soon as the 4004 arrives (about
  // 0.2 s: the match check is the new pool's first query). With 0.5 s, a slow moment in a
  // full test run (25 Dec) let both sockets "pass" before the close came.
  it('fails both WebSocket checks when the demo match is missing (the server closes with 4004)', async () => {
    await pool.query("DELETE FROM matches WHERE id = 'demo'");
    const baseUrl = await serve();

    const results = await smoke({ baseUrl, wsHoldMs: 5000 });

    const failed = failures(results);
    expect(failed.map((result) => result.name)).toEqual([
      'websocket, no Origin',
      'websocket, unknown Origin',
    ]);
    for (const result of failed) {
      expect(result.detail).toContain('then closed with code 4004 (Unknown match)');
    }
  }, 15_000);

  it('never prints the generated password or the token', async () => {
    const baseUrl = await serve();

    const results = await smoke({ baseUrl });

    const output = JSON.stringify(results);
    expect(output).not.toMatch(/eyJ/); // JWTs start with eyJ
    expect(output).not.toMatch(/password/i);
  });

  it('reports a CORS failure when the origin is not on the allowlist', async () => {
    const baseUrl = await serve();

    const results = await smoke({ baseUrl, origin: 'https://not-allowed.example' });

    expect(failures(results).map((result) => result.name)).toEqual(['CORS preflight']);
  });

  it('--rate-limit: passes when the server limit matches and the forwarded IP cannot be spoofed', async () => {
    // The test connects directly: no proxy in front, so the right hop count is 0.
    const baseUrl = await serve({ AUTH_RATE_LIMIT_MAX: '6', TRUST_PROXY_HOPS: '0' });

    const results = await smoke({ baseUrl, rateLimit: 6 });

    expect(failures(results)).toEqual([]);
    expect(results.slice(-2).map((result) => result.name)).toEqual([
      'rate limit',
      'rate limit, spoofed X-Forwarded-For',
    ]);
  });

  it('--rate-limit: fails when 429 arrives earlier than expected', async () => {
    const baseUrl = await serve({ AUTH_RATE_LIMIT_MAX: '5', TRUST_PROXY_HOPS: '0' });

    const results = await smoke({ baseUrl, rateLimit: 8 });

    expect(failures(results).map((result) => result.name)).toEqual(['rate limit']);
  });

  it('--rate-limit: flags a spoofable limit when more hops are trusted than there are proxies', async () => {
    // Directly connected, so there is no real proxy: trusting 1 hop lets the
    // client's own X-Forwarded-For entry become req.ip, which is the bug to catch.
    const baseUrl = await serve({ AUTH_RATE_LIMIT_MAX: '6', TRUST_PROXY_HOPS: '1' });

    const results = await smoke({ baseUrl, rateLimit: 6 });

    expect(failures(results).map((result) => result.name)).toEqual([
      'rate limit, spoofed X-Forwarded-For',
    ]);
  });
});
