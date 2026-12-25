import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { TEST_ENV } from '../testing/env.js';
import { createPool, sslOptionsFor } from './pool.js';

const SUPABASE_URL =
  'postgres://postgres.abc:pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres';

describe('sslOptionsFor', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it.each(['localhost', '127.0.0.1', '[::1]'])('uses no SSL for a local database (%s)', (host) => {
    expect(sslOptionsFor(`postgres://u:p@${host}:5432/krikbuzz_test`)).toBe(false);
  });

  it('verifies a remote database against the CA certificate', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'krikbuzz-ca-'));
    const caPath = path.join(dir, 'ca.crt');
    await writeFile(caPath, 'FAKE CA');

    expect(sslOptionsFor(SUPABASE_URL, caPath)).toEqual({
      ca: 'FAKE CA',
      rejectUnauthorized: true,
    });
  });

  it('explains where to get the CA certificate when it is missing', () => {
    const missing = path.join(tmpdir(), 'definitely-missing-krikbuzz-ca.crt');

    expect(() => sslOptionsFor(SUPABASE_URL, missing)).toThrow(/SSL Configuration/);
  });
});

describe('createPool', () => {
  it('refuses an sslmode parameter, because it would override the SSL settings in code', () => {
    expect(() => createPool(`${SUPABASE_URL}?sslmode=require`)).toThrow(/sslmode/);
  });

  // pg closes a connection after 10 s unused by default. With a 20 s pre-match break, the
  // ball after it waited for a new connection to Supabase (853 ms against 122 ms: pool.ts).
  // There are no breaks by default since 25 Dec, but a deployment can still set these.
  it('keeps idle connections open through breaks of 20 s and 10 s', async () => {
    const { simulator } = loadConfig({
      ...TEST_ENV,
      PRE_MATCH_MS: '20000',
      INNINGS_BREAK_MS: '10000',
    });
    const pool = createPool('postgres://u:p@localhost:5432/krikbuzz_test');
    try {
      expect(pool.options.idleTimeoutMillis).toBeGreaterThan(
        Math.max(simulator.preMatchMs, simulator.inningsBreakMs),
      );
    } finally {
      await pool.end();
    }
  });
});
