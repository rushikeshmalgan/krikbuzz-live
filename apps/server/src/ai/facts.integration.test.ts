// The facts Ask answers from (T-015), built with SQL on the local test database in
// TEST_DATABASE_URL. The balls come from the real simulator with scripted outcomes, so every
// expected number below can be worked out by hand from the script.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import pg, { type Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import type { Outcome } from '../sim/engine.js';
import { createSimulator } from '../sim/simulator.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { loadFacts } from './facts.js';

const testUrl = process.env.TEST_DATABASE_URL;

const dot: Outcome = { kind: 'runs', runs: 0 };
const one: Outcome = { kind: 'runs', runs: 1 };
const four: Outcome = { kind: 'runs', runs: 4 };
const six: Outcome = { kind: 'runs', runs: 6 };
const wicket: Outcome = { kind: 'wicket' };
const wide: Outcome = { kind: 'wide' };
const legbye: Outcome = { kind: 'legbye', runs: 1 };

describe.skipIf(testUrl === undefined || testUrl === '')('loadFacts (TEST_DATABASE_URL)', () => {
  let pool: Pool;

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
    // 'tiny' has 1 over per innings, so a whole match takes a few balls.
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
              ('tiny', 'India', 'Australia', 'live', 1, 0, 1, '{}')`,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Bowls these outcomes, in order, for the match.
  async function bowl(matchId: string, outcomes: Outcome[]): Promise<void> {
    const script = [...outcomes];
    const simulator = createSimulator({
      pool,
      matchId,
      intervalMs: 2500,
      chooseOutcome: () => script.shift() ?? dot,
    });
    for (let i = 0; i < outcomes.length; i += 1) {
      await simulator.tick();
    }
  }

  async function factsOf(matchId: string) {
    const facts = await loadFacts(pool, matchId);
    if (facts === null) {
      throw new Error(`no facts for ${matchId}`);
    }
    return facts;
  }

  const lines = (text: string): string[] => text.split('\n');

  it('returns null for a match that does not exist', async () => {
    expect(await loadFacts(pool, 'nope')).toBeNull();
  });

  it('describes a match before its first ball', async () => {
    const facts = await factsOf('demo');

    expect(facts.teams).toEqual(['India', 'Australia']);
    expect(facts.situation).toEqual({
      innings: 1,
      battingTeam: 'India',
      runs: 0,
      wickets: 0,
      overs: '0.0',
      runRate: null,
      started: false,
      chase: null,
      pause: null,
    });
    expect(lines(facts.text)).toEqual([
      'Match: India v Australia, 5 overs per innings. Status: live.',
      'Players, India: K. Dhanraj, A. Sathe, N. Bhosale, S. Karnik, P. Chitnis, O. Joglekar, H. Sabnis, M. Gokhale, I. Wagle, Y. Kamath, T. Pillai.',
      'Players, Australia: L. Brockway, J. Tennant, O. Pellow, R. Ashdown, N. Kettering, H. Calloway, E. Rourke, D. Fairweather, C. Prescott, T. Wexley, A. Thornbury.',
      'Innings 1 (now): India 0/0 after 0.0 overs, no run rate yet.',
      'At the crease: K. Dhanraj (on strike) and A. Sathe.',
      'No ball has been bowled yet in this match.',
    ]);
  });

  it('gives the score, the batters and bowlers totals and every ball of an over', async () => {
    // K. Dhanraj hits a four and a single; A. Sathe faces a wide and is out; N. Bhosale hits a
    // six, a dot, then a leg-bye ends the over (the batters cross, then swap ends).
    await bowl('demo', [four, one, wide, wicket, six, dot, legbye]);

    const facts = await factsOf('demo');

    expect(facts.situation).toEqual({
      innings: 1,
      battingTeam: 'India',
      runs: 13,
      wickets: 1,
      overs: '1.0',
      runRate: 13,
      started: true,
      chase: null,
      pause: null,
    });
    expect(lines(facts.text).slice(3)).toEqual([
      'Innings 1 (now): India 13/1 after 1.0 overs (extras 2), run rate 13.',
      'At the crease: N. Bhosale (on strike) and K. Dhanraj.',
      'Batting, innings 1 (India): K. Dhanraj 5 runs off 2 balls (1 four), not out; A. Sathe 0 runs off 1 ball, out; N. Bhosale 6 runs off 3 balls (1 six), not out.',
      'Bowling, innings 1 (Australia): A. Thornbury 1.0 overs, 12 runs, 1 wicket.',
      'Last 7 balls, oldest first:',
      '- Innings 1, ball 0.1: A. Thornbury to K. Dhanraj, FOUR! Score 4/0.',
      '- Innings 1, ball 0.2: A. Thornbury to K. Dhanraj, 1 run. Score 5/0.',
      '- Innings 1, ball 0.3 (extra delivery): A. Thornbury to A. Sathe, wide. Score 6/0.',
      '- Innings 1, ball 0.3: A. Thornbury to A. Sathe, OUT! Score 6/1.',
      '- Innings 1, ball 0.4: A. Thornbury to N. Bhosale, SIX! Score 12/1.',
      '- Innings 1, ball 0.5: A. Thornbury to N. Bhosale, no run. Score 12/1.',
      '- Innings 1, ball 0.6: A. Thornbury to N. Bhosale, 1 leg-bye. Score 13/1.',
    ]);
  });

  it('keeps only the last 12 balls', async () => {
    await bowl(
      'demo',
      Array.from({ length: 14 }, () => dot),
    );

    const { text } = await factsOf('demo');

    const balls = lines(text).filter((line) => line.startsWith('- '));
    expect(balls).toHaveLength(12);
    expect(text).toContain('Last 12 balls, oldest first:');
    expect(balls[0]).toContain('ball 0.3:');
    expect(balls[11]).toContain('ball 2.2:');
  });

  it('in the chase, gives the first innings, the target and the required rate', async () => {
    // India make 8 in their one over; Australia then score 1 and 4 off the first two balls.
    await bowl('tiny', [four, four, dot, dot, dot, dot, one, four]);

    const facts = await factsOf('tiny');

    expect(facts.situation).toEqual({
      innings: 2,
      battingTeam: 'Australia',
      runs: 5,
      wickets: 0,
      overs: '0.2',
      runRate: 15,
      started: true,
      chase: { target: 9, runsNeeded: 4, ballsLeft: 4, requiredRate: 6 },
      pause: null,
    });
    expect(lines(facts.text).slice(3)).toEqual([
      'Innings 1 (complete): India 8/0 in 1.0 overs, run rate 8.',
      'Innings 2 (now): Australia 5/0 after 0.2 overs, run rate 15.',
      'Target 9: Australia need 4 runs from 4 balls, required run rate 6.',
      'At the crease: J. Tennant (on strike) and L. Brockway.',
      'Batting, innings 1 (India): K. Dhanraj 8 runs off 6 balls (2 fours), not out.',
      'Bowling, innings 1 (Australia): A. Thornbury 1.0 overs, 8 runs, 0 wickets.',
      'Batting, innings 2 (Australia): L. Brockway 1 run off 1 ball, not out; J. Tennant 4 runs off 1 ball (1 four), not out.',
      'Bowling, innings 2 (India): T. Pillai 0.2 overs, 5 runs, 0 wickets.',
      'Last 8 balls, oldest first:',
      '- Innings 1, ball 0.1: A. Thornbury to K. Dhanraj, FOUR! Score 4/0.',
      '- Innings 1, ball 0.2: A. Thornbury to K. Dhanraj, FOUR! Score 8/0.',
      '- Innings 1, ball 0.3: A. Thornbury to K. Dhanraj, no run. Score 8/0.',
      '- Innings 1, ball 0.4: A. Thornbury to K. Dhanraj, no run. Score 8/0.',
      '- Innings 1, ball 0.5: A. Thornbury to K. Dhanraj, no run. Score 8/0.',
      '- Innings 1, ball 0.6: A. Thornbury to K. Dhanraj, no run. Score 8/0.',
      '- Innings 2, ball 0.1: T. Pillai to L. Brockway, 1 run. Score 1/0.',
      '- Innings 2, ball 0.2: T. Pillai to J. Tennant, FOUR! Score 5/0.',
    ]);
  });

  it('describes the current cycle only, not the one before it', async () => {
    // A whole match in 'tiny' (India 8, Australia pass it with a third four), then the first
    // ball of the next cycle.
    await bowl('tiny', [four, four, dot, dot, dot, dot, four, four, four, dot]);

    const { text, situation } = await factsOf('tiny');

    expect(situation.innings).toBe(1);
    expect(situation.overs).toBe('0.1');
    expect(lines(text).filter((line) => line.startsWith('- '))).toEqual([
      '- Innings 1, ball 0.1: A. Thornbury to K. Dhanraj, no run. Score 0/0.',
    ]);
    expect(text).not.toContain('Innings 2');
  });

  // The break helpers (sim/breaks.ts) time a break from the last ball's created_at.
  const breaks = { preMatchMs: 20_000, inningsBreakMs: 20_000 };
  async function lastBallAt(matchId: string): Promise<number> {
    const { rows } = await pool.query<{ created_at: Date }>(
      'SELECT created_at FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
      [matchId],
    );
    return (rows[0]?.created_at ?? new Date(0)).getTime();
  }

  it('in the innings break, says so and when innings 2 starts', async () => {
    // India make 8 in their one over, which ends innings 1.
    await bowl('tiny', [four, four, dot, dot, dot, dot]);
    const ended = await lastBallAt('tiny');

    // 14.5 seconds are left: the answer says 15, as a countdown would.
    const facts = await loadFacts(pool, 'tiny', breaks, new Date(ended + 5_500));

    expect(facts?.situation).toEqual({
      innings: 2,
      battingTeam: 'Australia',
      runs: 0,
      wickets: 0,
      overs: '0.0',
      runRate: null,
      started: true,
      chase: { target: 9, runsNeeded: 9, ballsLeft: 6, requiredRate: 9 },
      pause: { status: 'innings_break', secondsLeft: 15 },
    });
    expect(lines(facts?.text ?? '')[0]).toBe(
      'Match: India v Australia, 1 overs per innings. Status: innings break; innings 2 starts in 15 seconds.',
    );
    // Once the break is over, play is due: no break any more.
    const after = await loadFacts(pool, 'tiny', breaks, new Date(ended + 20_000));
    expect(after?.situation.pause).toBeNull();
    expect(lines(after?.text ?? '')[0]).toContain('Status: live.');
  });

  it('in the break before the next match, says when it starts', async () => {
    // A whole match: India 8, Australia pass it with a third four. The result ball moves the
    // match to the next cycle, which has no balls yet.
    await bowl('tiny', [four, four, dot, dot, dot, dot, four, four, four]);
    const ended = await lastBallAt('tiny');

    const facts = await loadFacts(pool, 'tiny', breaks, new Date(ended + 2_000));

    expect(facts?.situation).toMatchObject({
      innings: 1,
      battingTeam: 'India',
      started: false,
      chase: null,
      pause: { status: 'upcoming', secondsLeft: 18 },
    });
    expect(lines(facts?.text ?? '')[0]).toBe(
      'Match: India v Australia, 1 overs per innings. Status: break before the next match, whose first ball is due in 18 seconds.',
    );
  });

  it('gives no break while the admin has stopped the match', async () => {
    await bowl('tiny', [four, four, dot, dot, dot, dot]);
    const ended = await lastBallAt('tiny');
    await pool.query("UPDATE matches SET status = 'stopped' WHERE id = 'tiny'");

    const facts = await loadFacts(pool, 'tiny', breaks, new Date(ended + 5_000));

    expect(facts?.situation.pause).toBeNull();
    expect(lines(facts?.text ?? '')[0]).toContain('Status: stopped (paused by the admin).');
  });

  it('says when the match is stopped', async () => {
    await pool.query("UPDATE matches SET status = 'stopped' WHERE id = 'demo'");

    const { text } = await factsOf('demo');

    expect(lines(text)[0]).toBe(
      'Match: India v Australia, 5 overs per innings. Status: stopped (paused by the admin).',
    );
  });

  it('lists both line-ups as the players of the match', async () => {
    const { players } = await factsOf('demo');

    expect(players).toHaveLength(22);
    expect(players).toContain('K. Dhanraj');
    expect(players).toContain('A. Thornbury');
    expect(players).not.toContain('V. Halbe');
  });

  it('reads everything in one database round trip', async () => {
    await bowl('demo', [four, one]);
    const query = vi.spyOn(pg.Client.prototype, 'query');

    await factsOf('demo');

    expect(query).toHaveBeenCalledTimes(1);
  });
});
