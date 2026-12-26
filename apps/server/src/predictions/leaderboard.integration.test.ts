// GET /api/matches/:id/leaderboard, and the WebSocket messages after a scored over, through the
// real server (startServer, wired as in production) on the local test database in
// TEST_DATABASE_URL. Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import type { OverScored, Simulator } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';

const testUrl = process.env.TEST_DATABASE_URL;

// Chen's id is the lowest and Chen predicts first, so only the name order puts Bala first.
const CHEN = '00000000-0000-4000-8000-000000000001';
const BALA = '00000000-0000-4000-8000-000000000002';
const ASHA = '00000000-0000-4000-8000-000000000003';
const DEV = '00000000-0000-4000-8000-000000000004';
const ESHA = '00000000-0000-4000-8000-000000000005';

type Message = { type: string } & Record<string, unknown>;

describe.skipIf(testUrl === undefined || testUrl === '')('leaderboard (TEST_DATABASE_URL)', () => {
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
    await pool.query(
      'TRUNCATE balls, scored_overs, predictions, chat_messages, matches, users CASCADE',
    );
    await pool.query(
      `INSERT INTO users (id, email, name, password_hash, role)
         VALUES ($1, 'chen@example.com', 'Chen', 'unused', 'fan'),
                ($2, 'bala@example.com', 'Bala', 'unused', 'fan'),
                ($3, 'asha@example.com', 'Asha', 'unused', 'fan'),
                ($4, 'dev@example.com', 'Dev', 'unused', 'fan'),
                ($5, 'esha@example.com', 'Esha', 'unused', 'fan')`,
      [CHEN, BALA, ASHA, DEV, ESHA],
    );
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
                ('other', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
    );
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      ws.terminate();
    }
    await running?.close();
    running = undefined;
  });

  afterAll(async () => {
    await pool?.end();
  });

  // The loop is on, so startServer wires the scoring hook and the broadcasts as in
  // production, but its first ball is 3 s away: the tests stop it at once and use tick().
  async function serve(): Promise<{ server: RunningServer; simulator: Simulator }> {
    const config = loadConfig({ ...TEST_ENV, SIM_ENABLED: 'true', SIM_INTERVAL_MS: '3000' });
    const server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
    running = server;
    const { simulator } = server;
    if (simulator === null) {
      throw new Error('expected a simulator with SIM_ENABLED=true');
    }
    await simulator.stop();
    return { server, simulator };
  }

  async function getLeaderboard(
    port: number,
    matchId = 'demo',
  ): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`http://127.0.0.1:${port}/api/matches/${matchId}/leaderboard`);
    return { status: response.status, body: await response.json() };
  }

  interface ScoredRow {
    cycle?: number;
    over: number;
    points: number | null; // null = not scored: not bowled yet, or void
    matchId?: string;
    minutesAgo?: number;
  }

  // A scored prediction, written straight to the table (the GET only reads).
  async function scored(
    userId: string,
    { cycle = 1, over, points, matchId = 'demo', minutesAgo = 0 }: ScoredRow,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket, points, created_at)
         VALUES ($1, $2, $3, 1, $4, '0-5', $5, now() - make_interval(mins => $6))`,
      [userId, matchId, cycle, over, points, minutesAgo],
    );
  }

  describe('GET /api/matches/:id/leaderboard', () => {
    it('totals points across cycles; ties share a rank (1, 2, 2, 4) and are listed by name', async () => {
      await scored(CHEN, { over: 1, points: 10, minutesAgo: 5 });
      await scored(BALA, { over: 2, points: 10, minutesAgo: 4 });
      await scored(ASHA, { over: 3, points: 10 });
      await scored(ASHA, { cycle: 2, over: 1, points: 3 }); // another loop of the match
      await scored(DEV, { over: 1, points: 3 });
      await scored(DEV, { over: 2, points: 0 });
      await scored(ESHA, { over: 5, points: null }); // not scored (yet, or void): not listed
      await scored(ESHA, { over: 1, points: 10, matchId: 'other' }); // another match
      const { server } = await serve();

      expect(await getLeaderboard(server.port)).toEqual({
        status: 200,
        body: {
          leaderboard: [
            { rank: 1, userId: ASHA, name: 'Asha', points: 13, predictions: 2, exact: 1, close: 1 },
            { rank: 2, userId: BALA, name: 'Bala', points: 10, predictions: 1, exact: 1, close: 0 },
            { rank: 2, userId: CHEN, name: 'Chen', points: 10, predictions: 1, exact: 1, close: 0 },
            { rank: 4, userId: DEV, name: 'Dev', points: 3, predictions: 2, exact: 0, close: 1 },
          ],
        },
      });
    });

    it('is an empty list until a prediction is scored', async () => {
      await scored(ESHA, { over: 5, points: null });
      const { server } = await serve();

      expect(await getLeaderboard(server.port)).toEqual({
        status: 200,
        body: { leaderboard: [] },
      });
    });

    it('lists the top 50', async () => {
      await pool.query(
        `INSERT INTO users (email, name, password_hash)
           SELECT 'fan' || i || '@example.com', 'Fan ' || lpad(i::text, 2, '0'), 'unused'
           FROM generate_series(1, 51) AS i`,
      );
      await pool.query(
        `INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket, points)
           SELECT id, 'demo', 1, 1, 1, '0-5', 10 FROM users WHERE email LIKE 'fan%'`,
      );
      const { server } = await serve();

      const { body } = await getLeaderboard(server.port);
      const { leaderboard } = body as { leaderboard: { rank: number; name: string }[] };

      expect(leaderboard).toHaveLength(50);
      expect(leaderboard.every((entry) => entry.rank === 1)).toBe(true);
      expect(leaderboard.at(-1)?.name).toBe('Fan 50');
    });

    it('answers 404 NOT_FOUND for an unknown match', async () => {
      const { server } = await serve();

      expect(await getLeaderboard(server.port, 'nope')).toEqual({
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Match not found' } },
      });
    });
  });

  describe('live: after a scored over', () => {
    it("the over's last ball is followed by over_scored, then the leaderboard as GET has it", async () => {
      const { server, simulator } = await serve();
      // One fan on each bucket for over 1, through the API.
      const pickedBy = { '0-5': ASHA, '6-10': BALA, '11+': CHEN } as const;
      for (const [bucket, userId] of Object.entries(pickedBy)) {
        const response = await fetch(
          `http://127.0.0.1:${server.port}/api/matches/demo/predictions`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${signAccessToken({ id: userId, role: 'fan' }, TEST_ENV.JWT_SECRET)}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ innings: 1, over: 1, bucket }),
          },
        );
        expect(response.status).toBe(201);
      }
      const messages: Message[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=demo`);
      sockets.push(ws);
      ws.on('message', (data) => {
        if (!Buffer.isBuffer(data))
          throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
        const message = JSON.parse(data.toString('utf8')) as Message;
        // Viewer counts arrive on every join; this test is about the scoring messages.
        if (message.type !== 'viewers') {
          messages.push(message);
        }
      });
      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

      // The server's simulator picks outcomes at random: bowl until over 1 has been scored.
      let overScored: OverScored | null = null;
      let ticks = 0;
      while (overScored === null && ticks < 60) {
        overScored = (await simulator.tick())?.overScored ?? null;
        ticks += 1;
      }
      await vi.waitFor(() => expect(messages.at(-1)?.type).toBe('leaderboard'));

      expect(overScored).toMatchObject({ innings: 1, over: 1 });
      expect(messages.map((message) => message.type)).toEqual([
        ...Array<string>(ticks).fill('ball'),
        'over_scored',
        'leaderboard',
      ]);
      // Every run the batting side scored in the over, extras included.
      const runs = messages
        .filter((message) => message.type === 'ball')
        .reduce((sum, ball) => sum + Number(ball.runs) + Number(ball.extras), 0);
      expect(messages.at(-2)).toEqual({
        type: 'over_scored',
        innings: 1,
        over: 1,
        runs,
        bucket: overScored?.bucket,
      });
      const { body } = await getLeaderboard(server.port);
      expect(messages.at(-1)).toEqual({ type: 'leaderboard', ...(body as object) });
      // Whoever picked the over's bucket leads with 10.
      const { leaderboard } = body as { leaderboard: { userId: string }[] };
      expect(leaderboard).toHaveLength(3);
      expect(leaderboard[0]).toMatchObject({
        rank: 1,
        userId: pickedBy[overScored?.bucket as keyof typeof pickedBy],
        points: 10,
        exact: 1,
      });
    });

    it('GET reads the database once per scored over: a change between overs shows after the next one', async () => {
      await scored(CHEN, { over: 3, points: 10 });
      const { server, simulator } = await serve();
      const chenOnly = {
        status: 200,
        body: {
          leaderboard: [
            { rank: 1, userId: CHEN, name: 'Chen', points: 10, predictions: 1, exact: 1, close: 0 },
          ],
        },
      };
      expect(await getLeaderboard(server.port)).toEqual(chenOnly);

      // Written straight to the table, as no route can: points change only when an over is
      // scored, so the board in memory does not read it yet.
      await scored(BALA, { over: 4, points: 10 });
      expect(await getLeaderboard(server.port)).toEqual(chenOnly);

      let overScored: OverScored | null = null;
      for (let ticks = 0; overScored === null && ticks < 60; ticks += 1) {
        overScored = (await simulator.tick())?.overScored ?? null;
      }
      expect(overScored).toMatchObject({ innings: 1, over: 1 });
      await vi.waitFor(async () => {
        const { body } = await getLeaderboard(server.port);
        const { leaderboard } = body as { leaderboard: { userId: string }[] };
        expect(leaderboard.map((entry) => entry.userId)).toEqual([BALA, CHEN]);
      });
    });
  });
});
