// runLoadTest against a real local server on the local test database (TEST_DATABASE_URL),
// never Supabase. Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { runLoadTest } from './load.js';

const testUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(testUrl === undefined || testUrl === '')('runLoadTest (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  let server: RunningServer | undefined;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
    pool = createPool(testUrl ?? '');
    await resetTestDatabase(pool);
    await runMigrations(pool);
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  afterAll(async () => {
    await pool?.end();
  });

  // A ball every 100 ms, so a short run sees many balls.
  async function serve(): Promise<number> {
    const config = loadConfig({ ...TEST_ENV, SIM_ENABLED: 'true', SIM_INTERVAL_MS: '100' });
    server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
    return server.port;
  }

  it('every client gets every ball in order, and the delay is measured', async () => {
    const port = await serve();

    const report = await runLoadTest({
      url: `ws://127.0.0.1:${port}/ws?matchId=demo`,
      clients: 5,
      durationMs: 1500,
      graceMs: 300,
    });

    expect(report.connectFailures).toEqual([]);
    expect(report.closedEarly).toEqual([]);
    expect(report.missed).toEqual([]);
    expect(report.disordered).toEqual([]);
    expect(report.balls.length).toBeGreaterThanOrEqual(5);
    expect(report.balls.every((ball) => ball.receivedBy === 5)).toBe(true);
    expect(report.withoutSentAt).toBe(0);
    expect(report.server?.count).toBe(report.balls.length);
    expect(report.network?.count).toBe(report.balls.length * 5);
    expect(report.delay?.count).toBe(report.balls.length * 5);
    // One machine, one clock: the estimated offset must come out close to zero.
    expect(Math.abs(report.clock?.offsetMs ?? Number.NaN)).toBeLessThan(20);
    expect(report.passed).toBe(true);
  });

  it('fails, naming every client, when the server closes them (unknown match: 4004)', async () => {
    const port = await serve();

    const report = await runLoadTest({
      url: `ws://127.0.0.1:${port}/ws?matchId=nope`,
      clients: 3,
      durationMs: 300,
      graceMs: 100,
    });

    expect(report.closedEarly).toEqual([
      { client: 1, detail: 'code 4004 (Unknown match)' },
      { client: 2, detail: 'code 4004 (Unknown match)' },
      { client: 3, detail: 'code 4004 (Unknown match)' },
    ]);
    expect(report.passed).toBe(false);
  });

  it('reports clients that cannot connect at all', async () => {
    const port = await serve();

    const report = await runLoadTest({
      url: `ws://127.0.0.1:${port}/not-ws`,
      clients: 2,
      durationMs: 100,
      graceMs: 0,
    });

    expect(report.connected).toBe(0);
    expect(report.connectFailures).toEqual([
      { client: 1, error: 'Unexpected server response: 404' },
      { client: 2, error: 'Unexpected server response: 404' },
    ]);
    expect(report.passed).toBe(false);
  });
});
