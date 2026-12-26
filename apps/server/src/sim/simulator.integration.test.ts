// The simulator against the local test database in TEST_DATABASE_URL.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import pg, { type Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { applySimulateAction } from '../matches/queries.js';
import { NO_BREAKS } from './breaks.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { initialState, parseState, type Outcome } from './engine.js';
import {
  createSimulator,
  type BallEvent,
  type Simulator,
  type SimulatorOptions,
} from './simulator.js';

const testUrl = process.env.TEST_DATABASE_URL;

const dot: Outcome = { kind: 'runs', runs: 0 };
const four: Outcome = { kind: 'runs', runs: 4 };
const wide: Outcome = { kind: 'wide' };
const noBall: Outcome = { kind: 'noball', runs: 0 };

describe.skipIf(testUrl === undefined || testUrl === '')('simulator (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  const started: Simulator[] = [];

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
    await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
              ('tiny', 'India', 'Australia', 'live', 1, 0, 1, '{}')`,
    );
  });

  afterEach(async () => {
    // A failed test must not leave a loop running into the next one.
    await Promise.all(started.splice(0).map((simulator) => simulator.stop()));
    vi.restoreAllMocks();
  });

  function simulator(options: Partial<SimulatorOptions> = {}): Simulator {
    const created = createSimulator({
      pool,
      matchId: 'demo',
      intervalMs: 2500,
      chooseOutcome: () => dot,
      ...options,
    });
    started.push(created);
    return created;
  }

  async function ticks(sim: Simulator, count: number): Promise<(BallEvent | null)[]> {
    const events: (BallEvent | null)[] = [];
    for (let i = 0; i < count; i += 1) {
      events.push(await sim.tick());
    }
    return events;
  }

  async function matchRow(
    id = 'demo',
  ): Promise<{ last_seq: string; cycle: number; state: unknown }> {
    const { rows } = await pool.query<{ last_seq: string; cycle: number; state: unknown }>(
      'SELECT last_seq, cycle, state FROM matches WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (row === undefined) throw new Error(`no match ${id}`);
    return row;
  }

  async function storedSeqs(id = 'demo'): Promise<number[]> {
    const { rows } = await pool.query<{ seq: string }>(
      'SELECT seq FROM balls WHERE match_id = $1 ORDER BY seq',
      [id],
    );
    return rows.map((row) => Number(row.seq));
  }

  describe('one ball (tick)', () => {
    it('stores the ball with the next seq and returns it in the API shape, score included', async () => {
      const event = await simulator({ chooseOutcome: () => four }).tick();

      expect(event?.ball).toEqual({
        seq: 1,
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        ballInOver: 1,
        legal: true,
        runs: 4,
        extras: 0,
        extraType: null,
        wicket: false,
        batter: 'K. Dhanraj',
        bowler: 'A. Thornbury',
        score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 },
        // The template line is stored with the ball; T-014 may replace it with an AI line.
        commentary: 'A. Thornbury to K. Dhanraj, FOUR!',
        commentarySource: 'template',
        createdAt: event?.ball.createdAt,
      });
      expect(event?.ball.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(event).toMatchObject({
        overComplete: false,
        inningsComplete: false,
        matchComplete: false,
      });
      const match = await matchRow();
      expect(match.last_seq).toBe('1');
      expect(parseState(match.state)).toMatchObject({
        legalBallsInOver: 1,
        deliveriesInOver: 1,
        runs: 4,
      });
    });

    it('bowls nothing for a stopped match', async () => {
      await pool.query("UPDATE matches SET status = 'stopped' WHERE id = 'demo'");

      expect(await simulator().tick()).toBeNull();
      expect(await storedSeqs()).toEqual([]);
      expect((await matchRow()).last_seq).toBe('0');
    });

    it('bowls nothing for an unknown match', async () => {
      expect(await simulator({ matchId: 'nope' }).tick()).toBeNull();
    });
  });

  describe('round trips (each one costs the network trip to the database)', () => {
    it('after the first ball, every ball is one statement, over and cycle ends included', async () => {
      // Match 'tiny': 6 balls an over and 12 a cycle, so balls 2 to 13 cross both ends.
      const sim = simulator({ matchId: 'tiny' });
      await sim.tick(); // the first ball reads the match under the lock
      const queries = vi.spyOn(pg.Client.prototype, 'query');

      const events = await ticks(sim, 12);

      expect(queries).toHaveBeenCalledTimes(12);
      expect(events.map((event) => event?.ball.seq)).toEqual(
        Array.from({ length: 12 }, (_, i) => i + 2),
      );
      expect(events[10]).toMatchObject({ matchComplete: true, ball: { seq: 12, cycle: 1 } });
      expect(events[11]?.ball).toMatchObject({ seq: 13, cycle: 2, over: 1, ballInOver: 1 });
    });

    it('createdAt is when the ball was bowled, on the server clock, and is stored as such', async () => {
      const sim = simulator();
      vi.useFakeTimers({ toFake: ['Date'] });
      let first: BallEvent | null;
      let second: BallEvent | null;
      try {
        vi.setSystemTime(new Date('2030-01-02T03:04:05.678Z'));
        first = await sim.tick(); // under the lock
        vi.setSystemTime(new Date('2030-01-02T03:04:08.178Z'));
        second = await sim.tick(); // one statement
      } finally {
        vi.useRealTimers();
      }

      expect(first?.ball.createdAt).toBe('2030-01-02T03:04:05.678Z');
      expect(second?.ball.createdAt).toBe('2030-01-02T03:04:08.178Z');
      const { rows } = await pool.query<{ created_at: Date }>(
        "SELECT created_at FROM balls WHERE match_id = 'demo' ORDER BY seq",
      );
      expect(rows.map((row) => row.created_at.toISOString())).toEqual([
        '2030-01-02T03:04:05.678Z',
        '2030-01-02T03:04:08.178Z',
      ]);
    });
  });

  describe('the match changed by someone else between two balls', () => {
    it('stopped by /simulate: the next ball stores nothing', async () => {
      const sim = simulator();
      await sim.tick();

      await applySimulateAction(pool, 'demo', 'stop', NO_BREAKS);

      expect(await sim.tick()).toBeNull();
      expect(await storedSeqs()).toEqual([1]);
    });

    it('stopped and started again: the next ball carries on from the stored state', async () => {
      const sim = simulator();
      await sim.tick();
      await applySimulateAction(pool, 'demo', 'stop', NO_BREAKS);
      await sim.tick();

      await applySimulateAction(pool, 'demo', 'start', NO_BREAKS);

      expect((await sim.tick())?.ball).toMatchObject({ seq: 2, over: 1, ballInOver: 2 });
    });

    it('reset by /simulate: the next ball starts the new cycle from its first ball', async () => {
      const sim = simulator();
      await ticks(sim, 3);

      await applySimulateAction(pool, 'demo', 'reset', NO_BREAKS);

      expect((await sim.tick())?.ball).toMatchObject({
        seq: 4,
        cycle: 2,
        innings: 1,
        over: 1,
        ballInOver: 1,
      });
    });

    it("another instance's ball: the next ball follows it, with no reused seq or forked state", async () => {
      const a = simulator();
      const b = simulator();
      await a.tick();
      await b.tick();

      expect((await a.tick())?.ball).toMatchObject({ seq: 3, over: 1, ballInOver: 3 });
      expect(await storedSeqs()).toEqual([1, 2, 3]);
      expect(parseState((await matchRow()).state)).toMatchObject({ legalBallsInOver: 3 });
    });
  });

  describe('restart', () => {
    it('a new simulator resumes mid-over from matches.state: seq continues with no gap', async () => {
      await ticks(simulator(), 3);

      // A fresh instance, as after a server restart: it knows nothing but the database.
      const events = await ticks(simulator(), 4);

      expect(await storedSeqs()).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(events.map((e) => [e?.ball.over, e?.ball.ballInOver])).toEqual([
        [1, 4],
        [1, 5],
        [1, 6],
        [2, 1],
      ]);
    });
  });

  describe('scoring hook (built in T-010)', () => {
    it("runs inside the transaction of an over's last ball, once per over", async () => {
      const calls: { seqAtCall: string; context: unknown }[] = [];
      const sim = simulator({
        onOverComplete: async ({ client, matchId, cycle, innings, over }) => {
          // Same transaction: it sees the new ball's seq before the commit.
          const { rows } = await client.query<{ last_seq: string }>(
            'SELECT last_seq FROM matches WHERE id = $1',
            [matchId],
          );
          calls.push({
            seqAtCall: rows[0]?.last_seq ?? '',
            context: { matchId, cycle, innings, over },
          });
          await client.query(
            "INSERT INTO scored_overs (match_id, cycle, innings, over_no, runs, bucket) VALUES ($1, $2, $3, $4, 0, '0-5')",
            [matchId, cycle, innings, over],
          );
          return null;
        },
      });

      await ticks(sim, 7);

      expect(calls).toEqual([
        { seqAtCall: '6', context: { matchId: 'demo', cycle: 1, innings: 1, over: 1 } },
      ]);
      const { rows } = await pool.query('SELECT over_no FROM scored_overs');
      expect(rows).toEqual([{ over_no: 1 }]);
    });

    it('if the hook fails, nothing is saved: no ball, seq and state unchanged, no listener called', async () => {
      let failing = true;
      const heard: number[] = [];
      const sim = simulator({
        onOverComplete: () =>
          failing ? Promise.reject(new Error('scoring failed')) : Promise.resolve(null),
      });
      sim.onBall((event) => heard.push(event.ball.seq));
      await ticks(sim, 5);

      await expect(sim.tick()).rejects.toThrow('scoring failed');

      expect(await storedSeqs()).toEqual([1, 2, 3, 4, 5]);
      const match = await matchRow();
      expect(match.last_seq).toBe('5');
      expect(parseState(match.state)).toMatchObject({ over: 1, legalBallsInOver: 5 });
      expect(heard).toEqual([1, 2, 3, 4, 5]);

      // Once the hook works again, the same delivery is bowled with the next free seq.
      failing = false;
      const retry = await sim.tick();
      expect(retry?.ball).toMatchObject({ seq: 6, over: 1, ballInOver: 6 });
    });

    it('what the hook scored reaches the listeners as overScored; every other ball has null', async () => {
      const scored = { innings: 1, over: 1, runs: 0, bucket: '0-5' };
      const sim = simulator({ onOverComplete: () => Promise.resolve(scored) });
      const heard: unknown[] = [];
      sim.onBall((event) => heard.push(event.overScored));

      const events = await ticks(sim, 7);

      const expected = [null, null, null, null, null, scored, null];
      expect(events.map((event) => event?.overScored)).toEqual(expected);
      expect(heard).toEqual(expected);
    });

    it('a hook that scored nothing (the over was already scored) gives null', async () => {
      const sim = simulator({ onOverComplete: () => Promise.resolve(null) });

      const events = await ticks(sim, 6);

      expect(events[5]).toMatchObject({ overComplete: true, overScored: null });
    });
  });

  describe('listeners (the WebSocket hub and commentary subscribe here)', () => {
    it('run after the commit: another connection already sees the ball', async () => {
      const sim = simulator();
      const visible: Promise<number>[] = [];
      sim.onBall((event) => {
        visible.push(
          pool
            .query<{ n: string }>('SELECT count(*) AS n FROM balls WHERE seq = $1', [
              event.ball.seq,
            ])
            .then((result) => Number(result.rows[0]?.n)),
        );
      });

      await ticks(sim, 2);

      expect(await Promise.all(visible)).toEqual([1, 1]);
    });

    it('a listener that throws does not stop other listeners or the simulator', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const sim = simulator();
      const heard: number[] = [];
      sim.onBall(() => {
        throw new Error('listener bug');
      });
      sim.onBall((event) => heard.push(event.ball.seq));

      await ticks(sim, 2);

      expect(heard).toEqual([1, 2]);
      expect(errors).toHaveBeenCalledWith('Simulator listener failed: Error');
    });

    it('stop hearing after unsubscribing', async () => {
      const sim = simulator();
      const heard: number[] = [];
      const unsubscribe = sim.onBall((event) => heard.push(event.ball.seq));
      await sim.tick();
      unsubscribe();
      await sim.tick();

      expect(heard).toEqual([1]);
    });
  });

  describe('cycles and retention', () => {
    // Match 'tiny' has 1 over per innings: 6 dot balls each, so 12 balls per cycle.
    it('after innings 2 a new cycle starts from {}; seq keeps counting', async () => {
      const events = await ticks(simulator({ matchId: 'tiny' }), 13);

      expect(events[11]).toMatchObject({
        matchComplete: true,
        ball: { cycle: 1, innings: 2, seq: 12 },
      });
      expect(events[12]?.ball).toMatchObject({
        seq: 13,
        cycle: 2,
        innings: 1,
        over: 1,
        ballInOver: 1,
      });
      // The lines of the innings' and the match's last balls say so (0 runs each: a tie).
      expect(events[5]?.ball.commentary).toBe(
        'A. Thornbury to K. Dhanraj, no run. End of innings: India 0/0 (1.0 overs). Australia need 1 to win.',
      );
      expect(events[11]?.ball.commentary).toBe('T. Pillai to L. Brockway, no run. Match tied.');
      const match = await matchRow('tiny');
      expect(match.cycle).toBe(2);
    });

    it('the state after the last ball of a cycle is the initial state', async () => {
      await ticks(simulator({ matchId: 'tiny' }), 12);

      expect(parseState((await matchRow('tiny')).state)).toEqual(initialState());
    });

    // Retention keeps 3 hours of balls (26 Dec; 24 hours before, and two cycles before that).
    it('keeps 3 hours of balls: finished cycles stay while their balls are younger', async () => {
      await ticks(simulator({ matchId: 'tiny' }), 36); // cycles 1, 2 and 3 finished

      expect((await matchRow('tiny')).cycle).toBe(4);
      expect(await storedSeqs('tiny')).toEqual(Array.from({ length: 36 }, (_, i) => 1 + i));
    });

    it('deletes the balls bowled more than 3 hours before the last ball of a cycle', async () => {
      const sim = simulator({ matchId: 'tiny' });
      await ticks(sim, 12); // cycle 1
      // As if cycle 1 had been bowled 3 hours and 1 minute ago.
      await pool.query(
        "UPDATE balls SET created_at = created_at - interval '3 hours 1 minute' WHERE match_id = 'tiny' AND cycle = 1",
      );

      await ticks(sim, 11); // cycle 2 but its last ball: retention runs only when a cycle ends
      expect(await storedSeqs('tiny')).toEqual(Array.from({ length: 23 }, (_, i) => 1 + i));

      await ticks(sim, 1); // the last ball of cycle 2
      expect(await storedSeqs('tiny')).toEqual(Array.from({ length: 12 }, (_, i) => 13 + i));
    });

    it('keeps a ball bowled 2 hours 59 minutes ago', async () => {
      const sim = simulator({ matchId: 'tiny' });
      await ticks(sim, 12);
      await pool.query(
        "UPDATE balls SET created_at = created_at - interval '2 hours 59 minutes' WHERE match_id = 'tiny' AND cycle = 1",
      );

      await ticks(sim, 12);
      expect(await storedSeqs('tiny')).toEqual(Array.from({ length: 24 }, (_, i) => 1 + i));
    });

    async function ballsPerCycle(id: string): Promise<{ cycle: number; n: string }[]> {
      const { rows } = await pool.query<{ cycle: number; n: string }>(
        'SELECT cycle, count(*) AS n FROM balls WHERE match_id = $1 GROUP BY cycle ORDER BY cycle',
        [id],
      );
      return rows;
    }

    it('keeps the cycle that just ended while the next one is played', async () => {
      await ticks(simulator({ matchId: 'tiny' }), 23); // cycle 1, then cycle 2 but its last ball

      expect(await ballsPerCycle('tiny')).toEqual([
        { cycle: 1, n: '12' },
        { cycle: 2, n: '11' },
      ]);
    });

    it('a ball that would end the cycle but is not stored deletes nothing', async () => {
      const sim = simulator({ matchId: 'tiny' });
      await ticks(sim, 23); // the next ball would end cycle 2 and delete cycle 1
      await applySimulateAction(pool, 'tiny', 'stop', NO_BREAKS);

      expect(await sim.tick()).toBeNull();

      expect(await ballsPerCycle('tiny')).toEqual([
        { cycle: 1, n: '12' },
        { cycle: 2, n: '11' },
      ]);
    });
  });

  describe('concurrency', () => {
    it('two simulators on the same match (e.g. a deploy overlap) never reuse a seq or fork the state', async () => {
      const a = simulator();
      const b = simulator();

      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? a : b).tick()));

      expect(await storedSeqs()).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      // 20 dot balls: 3 full overs and 2 balls of over 4, in seq order.
      const { rows } = await pool.query<{ over_no: number; ball_in_over: number }>(
        "SELECT over_no, ball_in_over FROM balls WHERE match_id = 'demo' ORDER BY seq",
      );
      expect(rows.map((r) => `${r.over_no}.${r.ball_in_over}`)).toEqual(
        Array.from({ length: 20 }, (_, i) => `${Math.floor(i / 6) + 1}.${(i % 6) + 1}`),
      );
      expect(parseState((await matchRow()).state)).toMatchObject({ over: 4, legalBallsInOver: 2 });
    });
  });

  describe('breaks: PRE_MATCH_MS after a result, INNINGS_BREAK_MS after innings 1', () => {
    // Match 'tiny' has 1 over an innings: with dots, ball 6 ends innings 1, ball 12 the cycle.
    const breaks = { preMatchMs: 20_000, inningsBreakMs: 10_000 };
    const t0 = new Date('2026-12-24T14:00:00.000Z');
    const after = (ms: number): Date => new Date(t0.getTime() + ms);

    // The clock only moves when the test moves it (Date alone is faked; timers stay real).
    function clockAt(time: Date): void {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(time);
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("innings 1's last ball starts the innings break: nothing is bowled until it ends", async () => {
      clockAt(t0);
      const sim = simulator({ matchId: 'tiny', breaks });

      const events = await ticks(sim, 6);
      clockAt(after(9_999));
      const during = await sim.tick();
      clockAt(after(10_000));
      const resumed = await sim.tick();
      const next = await sim.tick();

      expect(events[4]).toMatchObject({ inningsComplete: false, breakAfter: null, resumed: false });
      expect(events[5]).toMatchObject({
        inningsComplete: true,
        matchComplete: false,
        breakAfter: { status: 'innings_break', resumesAt: after(10_000) },
        resumed: false,
      });
      expect(during).toBeNull();
      expect(resumed).toMatchObject({
        ball: { seq: 7, innings: 2, over: 1, ballInOver: 1 },
        breakAfter: null,
        resumed: true,
      });
      expect(next).toMatchObject({ ball: { seq: 8 }, resumed: false });
    });

    it("a cycle's result starts the pre-match break; then the new cycle opens at innings 1, over 1", async () => {
      clockAt(t0);
      const sim = simulator({ matchId: 'tiny', breaks });
      await ticks(sim, 6);
      clockAt(after(10_000));
      const innings2 = await ticks(sim, 6);
      const result = innings2[5];

      clockAt(after(29_999));
      const during = await sim.tick();
      const storedDuring = await storedSeqs('tiny');
      clockAt(after(30_000));
      const first = await sim.tick();

      expect(result).toMatchObject({
        matchComplete: true,
        ball: { seq: 12, cycle: 1 },
        breakAfter: { status: 'upcoming', resumesAt: after(30_000) },
      });
      expect(during).toBeNull();
      expect(storedDuring).toHaveLength(12);
      expect(first).toMatchObject({
        ball: { seq: 13, cycle: 2, innings: 1, over: 1, ballInOver: 1 },
        resumed: true,
      });
    });

    it('a restarted server, or a second instance, finds the break in the database and waits too', async () => {
      clockAt(t0);
      await ticks(simulator({ matchId: 'tiny', breaks }), 6);
      const restarted = simulator({ matchId: 'tiny', breaks });

      clockAt(after(5_000));
      const during = await restarted.tick();
      clockAt(after(10_000));
      const resumed = await restarted.tick();

      expect(during).toBeNull();
      expect(resumed).toMatchObject({ ball: { seq: 7, innings: 2 }, resumed: true });
    });

    // A wide or no-ball isn't a ball of the over, but it is a delivery: once one is bowled the
    // innings is under way, and no simulator may take "over 1, no legal ball yet" for a break.
    it.each([
      ['a wide', wide],
      ['a no-ball', noBall],
    ])(
      '%s as the first delivery after the break ends it, for a restarted server too',
      async (_kind, illegal) => {
        // India make 8 (target 9), so the extra run of the wide or no-ball doesn't end the chase.
        const script: Outcome[] = [four, four, dot, dot, dot, dot, illegal];
        clockAt(t0);
        const sim = simulator({
          matchId: 'tiny',
          breaks,
          chooseOutcome: () => script.shift() ?? dot,
        });
        await ticks(sim, 6);

        clockAt(after(10_000));
        const first = await sim.tick();
        // Straight after it, a new simulator (a restart) reads the match from the database: over
        // 1 with no legal ball, the same as at the start of the break, but one delivery in.
        const restarted = await simulator({ matchId: 'tiny', breaks }).tick();
        const next = await sim.tick();

        expect(first).toMatchObject({
          ball: { seq: 7, innings: 2, over: 1, legal: false },
          breakAfter: null,
          resumed: true,
        });
        expect(restarted).toMatchObject({
          ball: { seq: 8, innings: 2, legal: true },
          resumed: false,
        });
        expect(next).toMatchObject({ ball: { seq: 9, innings: 2 } });
      },
    );

    it('an admin stop during a break holds play past its end; a start then goes on at once', async () => {
      clockAt(t0);
      const sim = simulator({ matchId: 'tiny', breaks });
      await ticks(sim, 6);

      clockAt(after(4_000));
      await applySimulateAction(pool, 'tiny', 'stop', breaks);
      clockAt(after(12_000));
      const whileStopped = await sim.tick();
      const storedWhileStopped = await storedSeqs('tiny');
      await applySimulateAction(pool, 'tiny', 'start', breaks);
      const afterStart = await sim.tick();

      expect(whileStopped).toBeNull();
      expect(storedWhileStopped).toHaveLength(6);
      expect(afterStart).toMatchObject({ ball: { seq: 7, innings: 2, over: 1 }, resumed: true });
    });

    it('stopped and started again within a break: the break still runs to its end', async () => {
      clockAt(t0);
      await ticks(simulator({ matchId: 'tiny', breaks }), 6);

      clockAt(after(4_000));
      await applySimulateAction(pool, 'tiny', 'stop', breaks);
      const startedAgain = await applySimulateAction(pool, 'tiny', 'start', breaks);
      // A new simulator knows nothing in memory: it reads the break from the database.
      const restarted = simulator({ matchId: 'tiny', breaks });
      clockAt(after(6_000));
      const duringBreak = await restarted.tick();
      clockAt(after(10_000));
      const resumed = await restarted.tick();

      expect(startedAgain).toMatchObject({
        status: 'innings_break',
        resumesAt: after(10_000).toISOString(),
      });
      expect(duringBreak).toBeNull();
      expect(resumed).toMatchObject({ ball: { seq: 7, innings: 2, over: 1 }, resumed: true });
    });

    // API_SPEC: a reset during a break takes effect when that break would have ended. The
    // simulator that bowled into the break keeps its end in memory and sleeps until then.
    it('an admin reset during a break: the new cycle starts when the break would have ended', async () => {
      clockAt(t0);
      const sim = simulator({ matchId: 'tiny', breaks });
      await ticks(sim, 6);

      clockAt(after(3_000));
      const summary = await applySimulateAction(pool, 'tiny', 'reset', breaks);
      const during = await sim.tick();
      clockAt(after(10_000));
      const first = await sim.tick();

      expect(summary).toMatchObject({ status: 'live', resumesAt: null, cycle: 2 });
      expect(during).toBeNull();
      expect(first).toMatchObject({
        ball: { seq: 7, cycle: 2, innings: 1, over: 1, ballInOver: 1 },
      });
    });

    it('after a reset during a break, a restarted server starts the new cycle at once', async () => {
      clockAt(t0);
      await ticks(simulator({ matchId: 'tiny', breaks }), 6);

      clockAt(after(3_000));
      await applySimulateAction(pool, 'tiny', 'reset', breaks);
      const first = await simulator({ matchId: 'tiny', breaks }).tick();

      expect(first).toMatchObject({ ball: { seq: 7, cycle: 2, innings: 1, over: 1 } });
    });

    it('without breaks (tests, PRE_MATCH_MS=0): play goes straight on, as before', async () => {
      const events = await ticks(simulator({ matchId: 'tiny' }), 13);

      expect(events.map((event) => event?.ball.seq)).toEqual(
        Array.from({ length: 13 }, (_, i) => i + 1),
      );
      expect(events.every((event) => event?.breakAfter === null && !event.resumed)).toBe(true);
    });

    it('the loop sleeps through a break, then keeps the ball interval', async () => {
      const sim = simulator({
        matchId: 'tiny',
        intervalMs: 20,
        breaks: { preMatchMs: 0, inningsBreakMs: 400 },
      });
      const bowled: BallEvent[] = [];
      sim.onBall((event) => bowled.push(event));
      sim.start();

      await vi.waitFor(() => expect(bowled.length).toBeGreaterThanOrEqual(9), { timeout: 5000 });
      await sim.stop();
      const gaps = bowled
        .slice(1, 9)
        .map(
          (event, i) => Date.parse(event.ball.createdAt) - Date.parse(bowled[i]!.ball.createdAt),
        );

      // Ball 6 ends innings 1: ball 7 comes 400 ms after it, every other ball about 20 ms on.
      expect(gaps[5]).toBeGreaterThanOrEqual(400);
      expect(gaps.filter((_, i) => i !== 5).every((gap) => gap < 400)).toBe(true);
    });

    it('with the default config (no breaks since 25 Dec), the loop keeps its interval across the innings change and into the next match', async () => {
      const { preMatchMs, inningsBreakMs } = loadConfig(TEST_ENV).simulator;
      const sim = simulator({
        matchId: 'tiny',
        intervalMs: 20,
        breaks: { preMatchMs, inningsBreakMs },
      });
      const bowled: BallEvent[] = [];
      sim.onBall((event) => bowled.push(event));
      sim.start();

      // Ball 6 ends innings 1 and ball 12 the match, so ball 13 is the next match's first.
      await vi.waitFor(() => expect(bowled.length).toBeGreaterThanOrEqual(13), { timeout: 4000 });
      await sim.stop();
      const gaps = bowled
        .slice(1, 13)
        .map(
          (event, i) => Date.parse(event.ball.createdAt) - Date.parse(bowled[i]!.ball.createdAt),
        );

      expect(bowled[5]).toMatchObject({ inningsComplete: true, breakAfter: null });
      expect(bowled[11]).toMatchObject({ matchComplete: true, breakAfter: null });
      expect(bowled[12]?.ball).toMatchObject({ cycle: 2, innings: 1 });
      // A break would be seconds without a ball; here each comes about 20 ms after the last.
      expect(Math.max(...gaps)).toBeLessThan(400);
    });
  });

  describe('the loop', () => {
    it('bowls on its own every intervalMs with no clients, and stop() halts it', async () => {
      const sim = simulator({ intervalMs: 20 });
      sim.start();

      const deadline = Date.now() + 3000;
      while ((await storedSeqs()).length < 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await sim.stop();
      const afterStop = (await storedSeqs()).length;
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(afterStop).toBeGreaterThanOrEqual(3);
      expect((await storedSeqs()).length).toBe(afterStop);
    });

    it('keeps going after a failed tick, and logs only the error type (never the message)', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let calls = 0;
      const sim = simulator({
        intervalMs: 20,
        chooseOutcome: () => {
          calls += 1;
          if (calls === 1) throw new Error('one bad tick');
          return dot;
        },
      });
      sim.start();

      const deadline = Date.now() + 3000;
      while ((await storedSeqs()).length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await sim.stop();

      expect(await storedSeqs()).toEqual(expect.arrayContaining([1, 2]));
      // Connection errors can name the database host or user, so the message is not logged.
      expect(errors).toHaveBeenCalledWith('Simulator tick failed: Error');
    });
  });
});
