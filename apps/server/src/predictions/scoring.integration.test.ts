// Scoring (T-010) against the local test database in TEST_DATABASE_URL: the simulator bowls
// scripted overs with the scoring hook set, as the server does, so every over is scored inside
// the transaction of its last ball. Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { applySimulateAction } from '../matches/queries.js';
import type { Outcome } from '../sim/engine.js';
import { createSimulator, type BallEvent, type Simulator } from '../sim/simulator.js';
import { waitUntilBlocked } from '../testing/locks.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { createPrediction } from './queries.js';
import type { Bucket } from './schemas.js';
import { scoreOver } from './score-over.js';

const testUrl = process.env.TEST_DATABASE_URL;

const ASHA = '00000000-0000-4000-8000-000000000001';
const BALA = '00000000-0000-4000-8000-000000000002';
const CHEN = '00000000-0000-4000-8000-000000000003';
const DEV = '00000000-0000-4000-8000-000000000004';

const dot: Outcome = { kind: 'runs', runs: 0 };
const one: Outcome = { kind: 'runs', runs: 1 };
const four: Outcome = { kind: 'runs', runs: 4 };
const six: Outcome = { kind: 'runs', runs: 6 };
const wide: Outcome = { kind: 'wide' };
const noBall: Outcome = { kind: 'noball', runs: 0 };
const fourByes: Outcome = { kind: 'bye', runs: 4 };
const oneLegBye: Outcome = { kind: 'legbye', runs: 1 };
const wicket: Outcome = { kind: 'wicket' };

describe.skipIf(testUrl === undefined || testUrl === '')('scoring (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  let sim: Simulator;
  const queue: Outcome[] = [];

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
    pool = createPool(testUrl ?? '');
    await resetTestDatabase(pool);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE balls, scored_overs, predictions, chat_messages, matches, users CASCADE',
    );
    await pool.query(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, 'asha@example.com', 'Asha', 'unused', 'fan'),
              ($2, 'bala@example.com', 'Bala', 'unused', 'fan'),
              ($3, 'chen@example.com', 'Chen', 'unused', 'fan'),
              ($4, 'dev@example.com', 'Dev', 'unused', 'fan')`,
      [ASHA, BALA, CHEN, DEV],
    );
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
    );
    queue.length = 0;
    // As in the server: the scoring hook runs inside the transaction of each over's last ball.
    sim = createSimulator({
      pool,
      matchId: 'demo',
      intervalMs: 2500,
      chooseOutcome: () => queue.shift() ?? dot,
      onOverComplete: scoreOver,
    });
  });

  async function bowl(outcomes: Outcome[]): Promise<(BallEvent | null)[]> {
    queue.push(...outcomes);
    const events: (BallEvent | null)[] = [];
    for (let i = 0; i < outcomes.length; i += 1) {
      events.push(await sim.tick());
    }
    return events;
  }

  async function predict(userId: string, innings: 1 | 2, over: number, bucket: Bucket) {
    await createPrediction(pool, { matchId: 'demo', userId, innings, over, bucket });
  }

  // Every prediction as "c<cycle> <innings>.<over> <name> <bucket>: <points>", easy to read in
  // a failing diff. "unscored" = points NULL (not bowled yet, or void).
  async function points(): Promise<string[]> {
    const { rows } = await pool.query<{
      name: string;
      cycle: number;
      innings: number;
      over_no: number;
      bucket: string;
      points: number | null;
    }>(
      `SELECT u.name, p.cycle, p.innings, p.over_no, p.bucket, p.points
       FROM predictions p JOIN users u ON u.id = p.user_id
       ORDER BY p.cycle, p.innings, p.over_no, u.name`,
    );
    return rows.map(
      (r) =>
        `c${r.cycle} ${r.innings}.${r.over_no} ${r.name} ${r.bucket}: ${r.points ?? 'unscored'}`,
    );
  }

  async function scoredOvers(): Promise<unknown[]> {
    const { rows } = await pool.query<Record<string, unknown>>(
      'SELECT cycle, innings, over_no, runs, bucket FROM scored_overs ORDER BY cycle, innings, over_no',
    );
    return rows;
  }

  async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  describe('an over is scored inside the transaction of its last ball', () => {
    it('extras count: 5 off the bat plus a wide and a no-ball is 7, "6-10": 10 for it, 3 for each neighbour', async () => {
      await predict(ASHA, 1, 1, '0-5');
      await predict(BALA, 1, 1, '6-10');
      await predict(CHEN, 1, 1, '11+');
      await predict(ASHA, 1, 2, '0-5'); // the next over: not bowled yet

      const events = await bowl([four, one, wide, noBall, dot, dot, dot, dot]);

      expect(events.map((event) => event?.overScored)).toEqual([
        ...Array<null>(7).fill(null),
        { innings: 1, over: 1, runs: 7, bucket: '6-10' },
      ]);
      expect(await scoredOvers()).toEqual([
        { cycle: 1, innings: 1, over_no: 1, runs: 7, bucket: '6-10' },
      ]);
      expect(await points()).toEqual([
        'c1 1.1 Asha 0-5: 3',
        'c1 1.1 Bala 6-10: 10',
        'c1 1.1 Chen 11+: 3',
        'c1 1.2 Asha 0-5: unscored',
      ]);
    });

    it('byes and leg-byes count too: 6 off the bat and 5 in byes is 11, "11+": "0-5" is two away, 0', async () => {
      await predict(ASHA, 1, 1, '0-5');
      await predict(BALA, 1, 1, '6-10');
      await predict(CHEN, 1, 1, '11+');

      await bowl([six, fourByes, oneLegBye, dot, dot, dot]);

      expect(await scoredOvers()).toEqual([
        { cycle: 1, innings: 1, over_no: 1, runs: 11, bucket: '11+' },
      ]);
      expect(await points()).toEqual([
        'c1 1.1 Asha 0-5: 0',
        'c1 1.1 Bala 6-10: 3',
        'c1 1.1 Chen 11+: 10',
      ]);
    });
  });

  describe('void overs: the innings ended before they were bowled', () => {
    it('all out in over 2: the part of over 2 is scored; overs 3 and 5 never are, innings 2 is', async () => {
      await predict(ASHA, 1, 2, '0-5');
      await predict(ASHA, 1, 3, '0-5');
      await predict(BALA, 1, 5, '11+');
      await predict(CHEN, 2, 1, '0-5');

      const allOut = await bowl(Array<Outcome>(10).fill(wicket));
      await bowl(Array<Outcome>(6).fill(dot)); // innings 2, over 1

      expect(allOut[9]).toMatchObject({
        inningsComplete: true,
        overScored: { innings: 1, over: 2, runs: 0, bucket: '0-5' },
      });
      expect(await scoredOvers()).toEqual([
        { cycle: 1, innings: 1, over_no: 1, runs: 0, bucket: '0-5' },
        { cycle: 1, innings: 1, over_no: 2, runs: 0, bucket: '0-5' },
        { cycle: 1, innings: 2, over_no: 1, runs: 0, bucket: '0-5' },
      ]);
      expect(await points()).toEqual([
        'c1 1.2 Asha 0-5: 10',
        'c1 1.3 Asha 0-5: unscored',
        'c1 1.5 Bala 11+: unscored',
        'c1 2.1 Chen 0-5: 10',
      ]);
    });

    it('a reset abandons the cycle: its predictions stay void; the new cycle scores only its own', async () => {
      await predict(ASHA, 1, 1, '0-5'); // cycle 1
      await applySimulateAction(pool, 'demo', 'reset');
      await predict(ASHA, 1, 1, '6-10'); // cycle 2: the same over again

      await bowl(Array<Outcome>(6).fill(dot)); // cycle 2, over 1: 0 runs

      expect(await points()).toEqual(['c1 1.1 Asha 0-5: unscored', 'c2 1.1 Asha 6-10: 3']);
      expect(await scoredOvers()).toEqual([
        { cycle: 2, innings: 1, over_no: 1, runs: 0, bucket: '0-5' },
      ]);
    });
  });

  describe('exactly once: scored_overs claims the over', () => {
    const overOne = { matchId: 'demo', cycle: 1, innings: 1, over: 1 };

    it('running the hook again for a scored over changes nothing, not even a prediction added since', async () => {
      await predict(ASHA, 1, 1, '0-5');
      await bowl(Array<Outcome>(6).fill(dot));
      // As if a prediction had got in afterwards (the T-009 lock prevents it; insert directly).
      await pool.query(
        `INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket)
         VALUES ($1, 'demo', 1, 1, 1, '11+')`,
        [DEV],
      );

      const again = await inTransaction((client) => scoreOver({ client, ...overOne }));

      expect(again).toBeNull();
      expect(await points()).toEqual(['c1 1.1 Asha 0-5: 10', 'c1 1.1 Dev 11+: unscored']);
      expect(await scoredOvers()).toHaveLength(1);
    });

    it('two transactions scoring the same over at once: the second waits for the first, then does nothing', async () => {
      await predict(ASHA, 1, 1, '0-5');
      // Bowl over 1 (six dots) without the hook, so it is left for the two transactions below.
      const plain = createSimulator({
        pool,
        matchId: 'demo',
        intervalMs: 2500,
        chooseOutcome: () => dot,
      });
      for (let i = 0; i < 6; i += 1) {
        await plain.tick();
      }
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await first.query('BEGIN');
        await second.query('BEGIN');
        expect(await scoreOver({ client: first, ...overOne })).toEqual({
          innings: 1,
          over: 1,
          runs: 0,
          bucket: '0-5',
        });

        const late = scoreOver({ client: second, ...overOne });
        await waitUntilBlocked(pool, '%INSERT INTO scored_overs%');
        await first.query('COMMIT');

        expect(await late).toBeNull();
        await second.query('COMMIT');
      } finally {
        // No-ops after COMMIT; free the locks if a check failed.
        await first.query('ROLLBACK');
        await second.query('ROLLBACK');
        first.release();
        second.release();
      }
      expect(await points()).toEqual(['c1 1.1 Asha 0-5: 10']);
      expect(await scoredOvers()).toHaveLength(1);
    });
  });
});
