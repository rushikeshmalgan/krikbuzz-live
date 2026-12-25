// The WebSocket match_status message around a break, through the real server (startServer,
// wired as in production) on the local test database in TEST_DATABASE_URL. Without
// TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import type { BallEvent } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';

const testUrl = process.env.TEST_DATABASE_URL;

type Message = { type: string } & Record<string, unknown>;

describe.skipIf(testUrl === undefined || testUrl === '')('match_status (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  let running: RunningServer | undefined;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
    pool = createPool(testUrl ?? '');
    await resetTestDatabase(pool);
    await runMigrations(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
    // One over an innings, so an innings ends within a few balls.
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 1, '{}')`,
    );
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      ws.terminate();
    }
    await running?.close();
    running = undefined;
    vi.useRealTimers();
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('a break starts after its ball (and the over_scored); play resuming is sent just before the next ball', async () => {
    // The loop is on so startServer wires the broadcasts as in production; the test stops it
    // and bowls with tick(). Only Date is faked, so the test moves the clock past the break.
    const config = loadConfig({
      ...TEST_ENV,
      SIM_ENABLED: 'true',
      SIM_INTERVAL_MS: '3000',
      INNINGS_BREAK_MS: '10000',
    });
    const server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
    running = server;
    const { simulator } = server;
    if (simulator === null) throw new Error('expected a simulator with SIM_ENABLED=true');
    await simulator.stop();

    const messages: Message[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=demo`);
    sockets.push(ws);
    ws.on('message', (data) => {
      if (!Buffer.isBuffer(data)) throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
      messages.push(JSON.parse(data.toString('utf8')) as Message);
    });
    await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T14:00:00.000Z'));
    // The server's simulator picks outcomes at random: bowl until innings 1 ends.
    let last: BallEvent | null = null;
    for (let i = 0; i < 40 && last?.inningsComplete !== true; i += 1) {
      last = await simulator.tick();
    }
    if (last === null) throw new Error('no ball');
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'match_status')).toBe(true));

    vi.setSystemTime(new Date('2026-12-24T14:00:09.999Z'));
    expect(await simulator.tick()).toBeNull(); // still the break
    vi.setSystemTime(new Date('2026-12-24T14:00:10.000Z'));
    const resumed = await simulator.tick();
    await vi.waitFor(() =>
      expect(messages.some((m) => m.type === 'ball' && m.seq === resumed?.ball.seq)).toBe(true),
    );

    // Only the messages from innings 1's last ball to the first ball of innings 2. With random
    // outcomes that ball can win the chase (1 over an innings: a small target), and then
    // over_scored and match_status "upcoming" follow it (25 Dec: a clean clone failed so).
    const lastSeq = last.ball.seq;
    const endIndex = messages.findIndex((m) => m.type === 'ball' && m.seq === lastSeq);
    const resumedIndex = messages.findIndex(
      (m) => m.type === 'ball' && m.seq === resumed?.ball.seq,
    );
    const window = messages
      .slice(endIndex, resumedIndex + 1)
      .filter((m) => m.type !== 'leaderboard' && m.type !== 'viewers');
    expect(window.map((m) => m.type)).toEqual([
      'ball',
      'over_scored',
      'match_status',
      'match_status',
      'ball',
    ]);
    expect(window.filter((m) => m.type === 'match_status')).toEqual([
      { type: 'match_status', status: 'innings_break', resumesAt: '2026-12-24T14:00:10.000Z' },
      { type: 'match_status', status: 'live', resumesAt: null },
    ]);
    expect(window.at(-1)).toMatchObject({ type: 'ball', seq: lastSeq + 1, innings: 2 });
  });

  it('an admin stop, start or reset reaches the fans as match_status, with the status GET shows', async () => {
    const config = loadConfig({ ...TEST_ENV, INNINGS_BREAK_MS: '10000' });
    const server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
    running = server;
    const admin = signAccessToken(
      { id: '00000000-0000-4000-8000-0000000000ad', role: 'admin' },
      TEST_ENV.JWT_SECRET,
    );
    const statuses: Message[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=demo`);
    sockets.push(ws);
    ws.on('message', (data) => {
      if (!Buffer.isBuffer(data)) throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
      const message = JSON.parse(data.toString('utf8')) as Message;
      if (message.type === 'match_status') statuses.push(message);
    });
    await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

    const answers: unknown[] = [];
    for (const action of ['stop', 'start', 'reset']) {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
        body: JSON.stringify({ action }),
      });
      expect(response.status).toBe(200);
      const { match } = (await response.json()) as { match: { status: string } };
      answers.push(match.status);
    }

    await vi.waitFor(() => expect(statuses).toHaveLength(3));
    expect(answers).toEqual(['stopped', 'live', 'live']);
    expect(statuses).toEqual([
      { type: 'match_status', status: 'stopped', resumesAt: null },
      { type: 'match_status', status: 'live', resumesAt: null },
      { type: 'match_status', status: 'live', resumesAt: null },
    ]);
  });
});
