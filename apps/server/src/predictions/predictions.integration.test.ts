// POST /api/matches/:id/predictions against the local test database in TEST_DATABASE_URL.
// The server's own loop is off (SIM_ENABLED=false in TEST_ENV); the tests bowl balls with
// their own simulator, so they decide exactly when an over starts.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { applySimulateAction } from '../matches/queries.js';
import { NO_BREAKS } from '../sim/breaks.js';
import { startServer, type RunningServer } from '../server.js';
import type { Outcome } from '../sim/engine.js';
import { createSimulator, type Simulator } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { waitUntilBlocked } from '../testing/locks.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';

const testUrl = process.env.TEST_DATABASE_URL;

const FAN_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_FAN_ID = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000003';

const OVER_LOCKED = {
  status: 409,
  body: { error: { code: 'OVER_LOCKED', message: 'Predictions for this over are closed' } },
};
const ALREADY_PREDICTED = {
  status: 409,
  body: { error: { code: 'ALREADY_PREDICTED', message: 'You have already predicted this over' } },
};

const dot: Outcome = { kind: 'runs', runs: 0 };
const wide: Outcome = { kind: 'wide' };
const wicket: Outcome = { kind: 'wicket' };

interface StoredPrediction {
  user_id: string;
  cycle: number;
  innings: number;
  over_no: number;
  bucket: string;
}

describe.skipIf(testUrl === undefined || testUrl === '')('predictions (TEST_DATABASE_URL)', () => {
  const config = { ...loadConfig(TEST_ENV), databaseUrl: testUrl ?? '', port: 0 };
  const fan = signAccessToken({ id: FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
  const otherFan = signAccessToken({ id: OTHER_FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
  const admin = signAccessToken({ id: ADMIN_ID, role: 'admin' }, TEST_ENV.JWT_SECRET);
  let pool: Pool;
  let server: RunningServer;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
    pool = createPool(config.databaseUrl);
    await resetTestDatabase(pool);
    await runMigrations(pool);
    server = await startServer(config);
  });

  afterAll(async () => {
    await server?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE balls, scored_overs, predictions, chat_messages, matches, users CASCADE',
    );
    // predictions.user_id references users, so the token's user must exist.
    await pool.query(
      `INSERT INTO users (id, email, name, password_hash, role)
         VALUES ($1, 'fan@example.com', 'Fan', 'unused', 'fan'),
                ($2, 'other@example.com', 'Other', 'unused', 'fan'),
                ($3, 'admin@example.com', 'Admin', 'unused', 'admin')`,
      [FAN_ID, OTHER_FAN_ID, ADMIN_ID],
    );
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
    );
  });

  // One simulator per test, bowling dot balls unless told otherwise.
  function simulator(): Simulator {
    return createSimulator({ pool, matchId: 'demo', intervalMs: 2500, chooseOutcome: () => dot });
  }

  // Bowls the given outcomes in order.
  async function bowl(outcomes: Outcome[], sim?: Simulator): Promise<void> {
    const queue = [...outcomes];
    const bowler =
      sim ??
      createSimulator({
        pool,
        matchId: 'demo',
        intervalMs: 2500,
        chooseOutcome: () => queue.shift() ?? dot,
      });
    for (let i = 0; i < outcomes.length; i += 1) {
      await bowler.tick();
    }
  }

  async function predict(
    token: string,
    body: { innings: number; over: number; bucket: string },
    matchId = 'demo',
  ): Promise<{ status: number; body: unknown }> {
    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/matches/${matchId}/predictions`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    return { status: response.status, body: await response.json() };
  }

  async function storedPredictions(): Promise<StoredPrediction[]> {
    const { rows } = await pool.query<StoredPrediction>(
      `SELECT user_id, cycle, innings, over_no, bucket FROM predictions
         ORDER BY created_at, user_id`,
    );
    return rows;
  }

  describe('accepted (201)', () => {
    it('answers { prediction } and stores it under the current cycle, filled in by the server', async () => {
      await pool.query("UPDATE matches SET cycle = 3 WHERE id = 'demo'");

      const result = await predict(fan, { innings: 1, over: 1, bucket: '6-10' });
      const { id } = (result.body as { prediction: { id: string } }).prediction;

      expect(result).toEqual({
        status: 201,
        body: { prediction: { id, innings: 1, over: 1, bucket: '6-10', points: null } },
      });
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(await storedPredictions()).toEqual([
        { user_id: FAN_ID, cycle: 3, innings: 1, over_no: 1, bucket: '6-10' },
      ]);
    });

    it('an admin may predict too', async () => {
      expect((await predict(admin, { innings: 1, over: 1, bucket: '11+' })).status).toBe(201);
    });

    it('the next over, after the previous one ends and before its first ball', async () => {
      await bowl(Array<Outcome>(6).fill(dot));

      expect((await predict(fan, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
    });

    it('future overs: a later over of this innings and any over of the next innings', async () => {
      await bowl([dot, dot]); // over 1 is under way

      expect((await predict(fan, { innings: 1, over: 3, bucket: '0-5' })).status).toBe(201);
      expect((await predict(fan, { innings: 2, over: 5, bucket: '11+' })).status).toBe(201);
    });

    it("during the breaks: innings 2's over 1 after innings 1, and the new cycle's over 1 after a result", async () => {
      await bowl(Array<Outcome>(30).fill(dot)); // innings 1 done: the innings break
      const inningsBreak = await predict(fan, { innings: 2, over: 1, bucket: '0-5' });
      await bowl(Array<Outcome>(30).fill(dot)); // the result: the pre-match break
      const preMatch = await predict(fan, { innings: 1, over: 1, bucket: '6-10' });

      expect([inningsBreak.status, preMatch.status]).toEqual([201, 201]);
      expect(await storedPredictions()).toEqual([
        { user_id: FAN_ID, cycle: 1, innings: 2, over_no: 1, bucket: '0-5' },
        { user_id: FAN_ID, cycle: 2, innings: 1, over_no: 1, bucket: '6-10' },
      ]);
    });
  });

  describe('locked (409 OVER_LOCKED)', () => {
    it('the current over once its first ball has been bowled', async () => {
      await bowl([dot]);

      expect(await predict(fan, { innings: 1, over: 1, bucket: '0-5' })).toEqual(OVER_LOCKED);
      expect(await storedPredictions()).toEqual([]);
    });

    it('a wide as the first delivery starts the over too', async () => {
      await bowl([wide]);

      expect(await predict(fan, { innings: 1, over: 1, bucket: '0-5' })).toEqual(OVER_LOCKED);
    });

    it('a finished over', async () => {
      await bowl(Array<Outcome>(6).fill(dot));

      expect(await predict(fan, { innings: 1, over: 1, bucket: '0-5' })).toEqual(OVER_LOCKED);
    });

    it('any over of a finished innings, even one never bowled (all out in over 2)', async () => {
      await bowl(Array<Outcome>(10).fill(wicket));

      expect(await predict(fan, { innings: 1, over: 5, bucket: '0-5' })).toEqual(OVER_LOCKED);
    });
  });

  describe('one prediction per fan per over (409 ALREADY_PREDICTED)', () => {
    it('a second prediction for the same over is refused, even with another bucket', async () => {
      await predict(fan, { innings: 1, over: 2, bucket: '0-5' });

      expect(await predict(fan, { innings: 1, over: 2, bucket: '11+' })).toEqual(ALREADY_PREDICTED);
      expect((await storedPredictions()).map((p) => p.bucket)).toEqual(['0-5']);
    });

    it('five at the same time for the same over: exactly one is saved', async () => {
      const results = await Promise.all(
        ['0-5', '6-10', '11+', '0-5', '6-10'].map((bucket) =>
          predict(fan, { innings: 1, over: 2, bucket }),
        ),
      );

      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 201)).toEqual(
        Array.from({ length: 4 }, () => ALREADY_PREDICTED),
      );
      expect(await storedPredictions()).toHaveLength(1);
    });

    it('other fans and other overs are separate', async () => {
      expect((await predict(fan, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
      expect((await predict(otherFan, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
      expect((await predict(fan, { innings: 1, over: 3, bucket: '0-5' })).status).toBe(201);
      expect((await predict(fan, { innings: 2, over: 2, bucket: '0-5' })).status).toBe(201);
    });

    it('a new cycle replays the same overs: after a reset the fan predicts innings 1 over 1 again', async () => {
      await predict(fan, { innings: 1, over: 1, bucket: '0-5' });
      await applySimulateAction(pool, 'demo', 'reset', NO_BREAKS);

      expect((await predict(fan, { innings: 1, over: 1, bucket: '6-10' })).status).toBe(201);
      expect((await storedPredictions()).map((p) => [p.cycle, p.bucket])).toEqual([
        [1, '0-5'],
        [2, '6-10'],
      ]);
    });
  });

  it('answers 404 NOT_FOUND for an unknown match', async () => {
    expect(await predict(fan, { innings: 1, over: 1, bucket: '0-5' }, 'nope')).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Match not found' } },
    });
  });

  it('answers 401 UNAUTHORIZED for a valid token whose user no longer exists (not a 500)', async () => {
    await pool.query('DELETE FROM users WHERE id = $1', [OTHER_FAN_ID]);

    expect(await predict(otherFan, { innings: 1, over: 1, bucket: '0-5' })).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
    });
    expect(await storedPredictions()).toEqual([]);
  });

  // The prediction's SELECT ... FOR SHARE against the simulator's one-statement ball
  // (WRITE_BALL), both on match 'demo' with over 2 next and not started. A gate transaction
  // fixes which of the two reaches the match row first.
  describe("racing the over's first ball (simulator one-statement path)", () => {
    it('prediction first: the ball waits until the prediction commits, so it is saved before the ball', async () => {
      const sim = simulator();
      await bowl(Array<Outcome>(6).fill(dot), sim); // the next tick is one statement
      const gate = await pool.connect();
      try {
        // Hold the prediction between its check and its insert: a SHARE table lock blocks
        // INSERT INTO predictions and nothing the ball does. The prediction waits there
        // with its FOR SHARE lock on the match row: the window a check-then-insert loses.
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE predictions IN SHARE MODE');
        const prediction = predict(fan, { innings: 1, over: 2, bucket: '0-5' });
        await waitUntilBlocked(pool, '%INSERT INTO predictions%');

        let ballStored = false;
        const ball = sim.tick().then((event) => {
          ballStored = true;
          return event;
        });
        // The over's first ball can't move the match on while the prediction holds the row.
        await waitUntilBlocked(pool, '%WITH moved%');
        expect(ballStored).toBe(false);

        await gate.query('COMMIT');
        expect((await prediction).status).toBe(201);
        expect((await ball)?.ball).toMatchObject({ over: 2, ballInOver: 1 });
        expect(await storedPredictions()).toHaveLength(1);
      } finally {
        await gate.query('ROLLBACK'); // a no-op after COMMIT; frees the others if a check failed
        gate.release();
      }
    });

    it('ball first: the prediction waits for the ball, sees the over has started, and gets 409', async () => {
      const sim = simulator();
      await bowl(Array<Outcome>(6).fill(dot), sim);
      const gate = await pool.connect();
      try {
        // The gate holds the match row. The ball queues for it first, then the prediction;
        // Postgres hands a row on in queue order, so when the gate lets go the ball's UPDATE
        // runs first and the prediction's SELECT ... FOR SHARE waits for the ball's commit.
        await gate.query('BEGIN');
        await gate.query("SELECT 1 FROM matches WHERE id = 'demo' FOR UPDATE");
        const ball = sim.tick();
        await waitUntilBlocked(pool, '%WITH moved%');
        const prediction = predict(fan, { innings: 1, over: 2, bucket: '0-5' });
        await waitUntilBlocked(pool, '%SELECT cycle, state FROM matches%');

        await gate.query('COMMIT');
        expect((await ball)?.ball).toMatchObject({ over: 2, ballInOver: 1 });
        // It read the state the ball left (over 2 started), not the one from before it.
        expect(await prediction).toEqual(OVER_LOCKED);
        expect(await storedPredictions()).toEqual([]);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
      }
    });
  });
});
