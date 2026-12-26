// The simulator's database side, and the loop that bowls a ball every intervalMs whether or
// not anyone is watching.
//
// A ball is normally ONE SQL statement (DB_SCHEMA "Insert a ball"): every statement costs a
// network round trip to the database, and fans wait for all of them. The simulator keeps the
// match as its last ball left it (`known`), works out the next ball in memory and writes it
// with WRITE_BALL, or, for an over's last ball when scoring is on, with the statement that
// also scores the over (scoreInStatement). Either one only applies if the match is still live
// and at the remembered last_seq and cycle; if anyone else changed it (/simulate, or a second
// instance during a deploy overlap), it changes nothing and the ball takes the locked path
// instead: a transaction that reads the match under SELECT ... FOR UPDATE. The locked path
// also bowls the first ball, and an over's last ball whose runs the simulator doesn't know
// (see bowlFromKnown). A ball that opens and ends its over is still one round trip: the lock
// first, then its statement, sent together (lockThenWrite).
//
// Hooks for later tasks:
// - onOverComplete (T-010 scoring): runs INSIDE the transaction of an over's last ball on the
//   locked path, so a ball and its over's scoring are saved together or not at all. What it
//   scored reaches the listeners as BallEvent.overScored.
// - scoreInStatement (T-010 scoring, 23 Dec): the same scoring as SQL added to the statement
//   of an over's last ball. Set together with onOverComplete, as the server does.
// - onBall listeners (T-007 WebSocket hub, T-014 AI commentary): run AFTER the commit,
//   so nobody hears about a ball the database doesn't have.
// Every ball is stored with a template commentary line; T-014 may replace it later.
//
// Breaks (24 Dec, sim/breaks.ts): after a cycle's result the loop waits breaks.preMatchMs
// before the new cycle's first ball, and after innings 1 breaks.inningsBreakMs before
// innings 2. The loop sleeps until the break ends, and tick() bowls nothing before then.
// A simulator that didn't bowl the ball that began it (a restart, a second instance) finds
// the break in the database on the locked path.
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { errorLabel } from '../log.js';
import { BALL_COLUMNS, toBall, type Ball, type BallRow } from '../matches/views.js';
import { breakAfterBall, breakAt, NO_BREAKS, type Breaks, type MatchBreak } from './breaks.js';
import { templateCommentary } from './commentary.js';
import {
  bowl,
  parseState,
  pickOutcome,
  type BowlResult,
  type MatchSetup,
  type Outcome,
  type SimState,
} from './engine.js';
import { teamSheet } from './teams.js';

// What the scoring (T-010) scored with an over's last ball, in its statement or on the locked
// path: the over, its runs (extras included) and its bucket.
export interface OverScored {
  innings: number;
  over: number;
  runs: number;
  bucket: string;
}

export interface BallEvent {
  ball: Ball;
  overComplete: boolean;
  inningsComplete: boolean;
  matchComplete: boolean;
  // The over this ball scored; null if it scored none (not an over's last ball, no scoring
  // set, or the over had been scored already).
  overScored: OverScored | null;
  // The break this ball starts (it ended innings 1 or the match); null if none.
  breakAfter: MatchBreak | null;
  // True for the first ball after a break this simulator waited out: play has resumed.
  resumed: boolean;
}

export type BallListener = (event: BallEvent) => void;

export interface OverCompleteContext {
  client: PoolClient; // the ball's transaction: use it, not the pool
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
}

// An over to score in the statement of its last ball.
export interface OverToScore {
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  runs: number; // every run of the over, extras included, its last ball's too
}

// Scoring in the statement of an over's last ball (the server's is in
// predictions/score-over.ts): one round trip for the ball and its over's scoring, where the
// locked path takes six.
export interface InStatementScoring {
  // BALL_CTES with WRITE_BALL's $1 to $20, then CTEs that claim and score the over with their
  // own parameters from $21. Returns the stored ball's columns plus `over_scored`: true if
  // this statement claimed the over.
  sql: string;
  // The over's parameters ($21 on), and what the listeners hear if the statement scores it.
  forOver: (over: OverToScore) => { params: unknown[]; scored: OverScored };
}

export interface SimulatorOptions {
  pool: Pool;
  matchId: string;
  intervalMs: number;
  // Tests script outcomes; the live loop picks them at random.
  chooseOutcome?: () => Outcome;
  // When set, an over's last ball on the locked path runs this inside its transaction. It
  // returns what it scored, or null if nothing.
  onOverComplete?: (context: OverCompleteContext) => Promise<OverScored | null>;
  // When set as well, an over's last ball usually scores its over in its own statement
  // instead of taking the locked path; see bowlFromKnown for when it can't.
  scoreInStatement?: InStatementScoring;
  // PRE_MATCH_MS and INNINGS_BREAK_MS. Default: no breaks, so a test can bowl a whole match
  // with tick() and never wait.
  breaks?: Breaks;
}

export interface Simulator {
  // Bowls one ball. Resolves null (and stores nothing) if the match is stopped, unknown or in
  // a break.
  tick: () => Promise<BallEvent | null>;
  start: () => void;
  // Stops the loop and waits for a ball in progress to finish.
  stop: () => Promise<void>;
  // Returns a function that unsubscribes.
  onBall: (listener: BallListener) => () => void;
}

// The match as a ball left it: everything the next ball is worked out from.
interface KnownMatch {
  setup: MatchSetup;
  cycle: number;
  lastSeq: string; // bigint: pg returns it as a string
  state: SimState;
  // Runs (extras included) of the deliveries already bowled in the next ball's over, added up
  // from the balls this simulator stored; null if it didn't store them all (it took over
  // mid-over). The guard keeps this true: if anyone else stores a ball, ours stores nothing
  // and the locked path reads the match again.
  overRuns: number | null;
}

interface LockedMatch {
  team_a: string;
  team_b: string;
  status: string;
  cycle: number;
  last_seq: string;
  overs_per_innings: number;
  state: unknown;
  last_ball_at: Date | null;
}

// The row of an over's last ball stored with its scoring: over_scored is true if its
// statement claimed the over.
type ScoredBallRow = BallRow & { over_scored: boolean };

// A ball stored on the locked path, with what the scoring hook scored in its transaction.
interface LockedBall {
  planned: PlannedBall;
  row: BallRow;
  overScored: OverScored | null;
}

// The next ball, worked out in memory; nothing is stored yet.
interface PlannedBall {
  from: KnownMatch;
  result: BowlResult;
  commentary: string;
  nextCycle: number;
  // When the ball was bowled, on this server's clock: the ball's createdAt.
  createdAt: Date;
}

// One statement, so one round trip, and all or nothing like a transaction: it moves the
// match on, stores the ball with its template line and, when the ball ends a cycle ($20),
// applies retention. The WHERE of the UPDATE is the guard: unless the match is still live
// and at the last_seq ($2) and cycle ($3) the ball was worked out from, no row is updated,
// so nothing is inserted or deleted and no row comes back.
// BALL_CTES are its three steps; the statement that also scores an over adds its own after
// them (predictions/score-over.ts).
export const BALL_CTES = `moved AS (
    UPDATE matches SET last_seq = last_seq + 1, cycle = $4, state = $5, updated_at = now()
    WHERE id = $1 AND status = 'live' AND last_seq = $2 AND cycle = $3
    RETURNING last_seq
  ), stored AS (
    INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs,
                       extras, extra_type, wicket, batter, bowler, score_runs, score_wkts,
                       commentary, commentary_source, created_at)
    SELECT $1, moved.last_seq, $3, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
           $18, 'template', $19
    FROM moved
    RETURNING ${BALL_COLUMNS}
  ), retained AS (
    -- Retention (DB_SCHEMA "Retention"): when a ball ends a cycle, delete the balls bowled
    -- more than 3 hours before it (since 26 Dec; 24 before; reset uses the same 3 hours,
    -- matches/queries.ts). By seq, through the primary key: every ball before the first one
    -- kept (seq and created_at rise together), so the read stops at the first young ball
    -- (0.4 ms with 24 hours of balls, measured locally on 25 Dec).
    DELETE FROM balls
    WHERE $20 AND match_id = $1 AND EXISTS (SELECT 1 FROM moved)
      AND seq < (SELECT seq FROM balls
                 WHERE match_id = $1 AND created_at >= $19::timestamptz - interval '3 hours'
                 ORDER BY seq LIMIT 1)
  )`;

const WRITE_BALL = `
  WITH ${BALL_CTES}
  SELECT * FROM stored`;

function knownFrom(row: LockedMatch): KnownMatch {
  const state = parseState(row.state);
  return {
    setup: {
      oversPerInnings: row.overs_per_innings,
      teams: [teamSheet(row.team_a), teamSheet(row.team_b)],
    },
    cycle: row.cycle,
    lastSeq: row.last_seq,
    state,
    // The row says how far the over has got, not what it scored: known only before it starts.
    overRuns: state.deliveriesInOver === 0 ? 0 : null,
  };
}

// The runs of the next ball's over once this ball is stored: 0 after an over's last ball (the
// next ball opens an over), and still unknown if they were.
function overRunsAfter({ from, result }: PlannedBall): number | null {
  if (result.overComplete) {
    return 0;
  }
  return from.overRuns === null ? null : from.overRuns + result.ball.runs + result.ball.extras;
}

function planBall(from: KnownMatch, outcome: Outcome, createdAt: Date): PlannedBall {
  const result = bowl(from.state, outcome, from.setup);
  return {
    from,
    result,
    commentary: templateCommentary(from.state, result, from.setup),
    // The last ball of a cycle still belongs to it; the match moves on to the next one.
    nextCycle: result.matchComplete ? from.cycle + 1 : from.cycle,
    createdAt,
  };
}

function writeParams(matchId: string, planned: PlannedBall): unknown[] {
  const { from, result, commentary, nextCycle, createdAt } = planned;
  const { ball } = result;
  return [
    matchId,
    from.lastSeq,
    from.cycle,
    nextCycle,
    JSON.stringify(result.next),
    ball.innings,
    ball.over,
    ball.ballInOver,
    ball.legal,
    ball.runs,
    ball.extras,
    ball.extraType,
    ball.wicket,
    ball.batter,
    ball.bowler,
    ball.scoreRuns,
    ball.scoreWickets,
    commentary,
    createdAt,
    result.matchComplete,
  ];
}

export function createSimulator({
  pool,
  matchId,
  intervalMs,
  chooseOutcome = () => pickOutcome(Math.random),
  onOverComplete,
  scoreInStatement,
  breaks = NO_BREAKS,
}: SimulatorOptions): Simulator {
  const listeners = new Set<BallListener>();
  // The match as this simulator's latest stored ball left it; null = read it under the lock.
  let known: KnownMatch | null = null;
  // The end of the break this simulator knows of: no ball before it. Set by a ball that
  // starts a break, or by the locked path finding one in the database; cleared by the next
  // ball stored.
  let resumesAt: Date | null = null;

  function notify(event: BallEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // One broken listener must not stop the others or the loop.
        console.error(`Simulator listener failed: ${errorLabel(error)}`);
      }
    }
  }

  // The ball is committed: remember where it left the match (unless a later ball came back
  // first, as overlapping ticks can), then tell the listeners straight away.
  function stored(planned: PlannedBall, row: BallRow, overScored: OverScored | null): BallEvent {
    const breakAfter = breakAfterBall(planned.result, planned.createdAt, breaks);
    // tick() only gets this far once a known break has ended, so this ball resumes play.
    const resumed = resumesAt !== null;
    if (known === null || Number(row.seq) > Number(known.lastSeq)) {
      known = {
        setup: planned.from.setup,
        cycle: planned.nextCycle,
        lastSeq: row.seq,
        state: planned.result.next,
        overRuns: overRunsAfter(planned),
      };
      resumesAt = breakAfter?.resumesAt ?? null;
    }
    const event: BallEvent = {
      ball: toBall(row),
      overComplete: planned.result.overComplete,
      inningsComplete: planned.result.inningsComplete,
      matchComplete: planned.result.matchComplete,
      overScored,
      breakAfter,
      resumed,
    };
    notify(event);
    return event;
  }

  async function bowlLocked(
    client: PoolClient,
    outcome: Outcome,
    createdAt: Date,
  ): Promise<LockedBall | null> {
    // FOR UPDATE locks the match row until COMMIT: a second simulator (a deploy overlap)
    // or /simulate waits here, so the state can never be read twice and forked.
    // last_ball_at times a break (sim/breaks.ts). FOR UPDATE locks only the matches row.
    const { rows } = await client.query<LockedMatch>(
      `SELECT team_a, team_b, status, cycle, last_seq, overs_per_innings, state,
              (SELECT created_at FROM balls
               WHERE balls.match_id = matches.id AND balls.seq = matches.last_seq) AS last_ball_at
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId],
    );
    const match = rows[0];
    if (match === undefined || match.status !== 'live') {
      return null;
    }
    // A break this simulator didn't start (a restart, or another instance bowled the ball
    // that began it): bowl nothing, and let the loop sleep until it ends.
    const current = breakAt(match.state, match.last_ball_at, breaks, createdAt);
    if (current !== null) {
      resumesAt = current.resumesAt;
      return null;
    }

    const planned = planBall(knownFrom(match), outcome, createdAt);
    const written = await client.query<BallRow>(WRITE_BALL, writeParams(matchId, planned));
    const row = written.rows[0];
    if (row === undefined) {
      throw new Error('The locked match did not take the ball');
    }
    const { ball, overComplete } = planned.result;
    let overScored: OverScored | null = null;
    if (overComplete && onOverComplete !== undefined) {
      overScored = await onOverComplete({
        client,
        matchId,
        cycle: match.cycle,
        innings: ball.innings,
        over: ball.over,
      });
    }
    return { planned, row, overScored };
  }

  async function lockedTick(outcome: Outcome, createdAt: Date): Promise<BallEvent | null> {
    const client = await pool.connect();
    let result: LockedBall | null;
    try {
      await client.query('BEGIN');
      result = await bowlLocked(client, outcome, createdAt);
      // Also ends the read-only transaction of a stopped or unknown match.
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
        client.release();
      } catch {
        // The connection itself is broken: release(true) discards it instead of reusing it.
        client.release(true);
      }
      throw error;
    }
    client.release();

    if (result === null) {
      // Stopped, unknown or in a break: nothing to remember, so the next ball reads the
      // match again.
      known = null;
      return null;
    }
    return stored(result.planned, result.row, result.overScored);
  }

  // BEGIN, a lock on the match row, `sql` and COMMIT, all sent before the first answer: the
  // pool's clients run in pipeline mode (db/pool.ts), so pg sends each query without waiting
  // for the one before, and the four cost one round trip. The database still runs them one
  // after another, and each statement sees the data as it is when that statement begins: `sql`
  // begins only once the lock is held. A failed statement aborts the transaction, the ones
  // after it fail too, and COMMIT rolls it back.
  async function lockThenWrite<R extends QueryResultRow>(
    sql: string,
    params: unknown[],
  ): Promise<R[]> {
    const client = await pool.connect();
    const sent = [
      client.query('BEGIN'),
      client.query('SELECT 1 FROM matches WHERE id = $1 FOR UPDATE', [matchId]),
      client.query<R>(sql, params),
      client.query('COMMIT'),
    ] as const;
    try {
      const [, , written] = await Promise.all(sent);
      client.release();
      return written.rows;
    } catch (error) {
      // Promise.all fails at the first failure, but COMMIT is on its way: wait for its answer
      // before the connection goes back to the pool. If COMMIT failed too, the connection
      // itself is broken: release(true) discards it instead of reusing it.
      const commitFailed = await sent[3].then(
        () => false,
        () => true,
      );
      client.release(commitFailed);
      throw error;
    }
  }

  // The ball in one statement (or one round trip), from what we know. Null if nothing was
  // stored: the ball needs the locked path, or the guard found the match changed since our
  // last ball.
  async function bowlFromKnown(planned: PlannedBall): Promise<BallEvent | null> {
    const { from } = planned;
    const { ball, overComplete } = planned.result;
    if (!(overComplete && onOverComplete !== undefined)) {
      // Not an over's last ball with scoring on, so there is nothing to score.
      const { rows } = await pool.query<BallRow>(WRITE_BALL, writeParams(matchId, planned));
      const row = rows[0];
      return row === undefined ? null : stored(planned, row, null);
    }
    if (scoreInStatement === undefined || from.overRuns === null) {
      return null;
    }
    const over = scoreInStatement.forOver({
      matchId,
      cycle: from.cycle,
      innings: ball.innings,
      over: ball.over,
      runs: from.overRuns + ball.runs + ball.extras,
    });
    const params = [...writeParams(matchId, planned), ...over.params];
    // A statement sees the predictions as they were when it began, even after waiting for a
    // prediction that holds the match row. After an over's first delivery that is enough:
    // that delivery locked the over (T-009), so every prediction for it was saved before.
    // A ball that opens and ends its over (all out, or the chase won, at its first delivery)
    // is the one that locks it, so it takes the lock first, in a statement of its own: the
    // statement after it begins once the lock is held, and sees a prediction it waited for.
    const rows =
      from.state.deliveriesInOver === 0
        ? await lockThenWrite<ScoredBallRow>(scoreInStatement.sql, params)
        : (await pool.query<ScoredBallRow>(scoreInStatement.sql, params)).rows;
    const row = rows[0];
    return row === undefined ? null : stored(planned, row, row.over_scored ? over.scored : null);
  }

  async function tick(): Promise<BallEvent | null> {
    // The ball is bowled now: this moment, on this server's clock, is its createdAt.
    const createdAt = new Date();
    if (resumesAt !== null && createdAt < resumesAt) {
      // A break this simulator knows of: no ball yet. Checked before an outcome is picked, so
      // a test's scripted outcomes aren't used up.
      return null;
    }
    const outcome = chooseOutcome();
    try {
      const from = known;
      if (from !== null) {
        const event = await bowlFromKnown(planBall(from, outcome, createdAt));
        if (event !== null) {
          return event;
        }
        // Nothing stored: read the match again, under the lock.
      }
      return await lockedTick(outcome, createdAt);
    } catch (error) {
      // A failure can leave the database ahead of us (a commit whose reply was lost), so
      // the next ball reads the match again.
      known = null;
      throw error;
    }
  }

  let running = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | null = null;

  async function runOnce(): Promise<void> {
    const startedAt = Date.now();
    inFlight = tick().then(
      () => undefined,
      (error: unknown) => {
        // Keep going: a database blip must not end the match for good.
        console.error(`Simulator tick failed: ${errorLabel(error)}`);
      },
    );
    await inFlight;
    inFlight = null;
    if (running) {
      schedule(nextDelay(startedAt));
    }
  }

  function nextDelay(startedAt: number): number {
    const now = Date.now();
    if (resumesAt !== null && resumesAt.getTime() > now) {
      // A break: wake when it ends. (Waking a moment early is harmless: tick() bowls nothing
      // and the loop sleeps for the rest.)
      return resumesAt.getTime() - now;
    }
    // Start-to-start timing: the gap between balls stays intervalMs however long a tick took.
    return Math.max(0, intervalMs - (now - startedAt));
  }

  function schedule(delayMs: number): void {
    timer = setTimeout(() => {
      void runOnce();
    }, delayMs);
  }

  return {
    tick,
    start() {
      if (running) {
        return;
      }
      running = true;
      schedule(intervalMs);
    },
    async stop() {
      running = false;
      clearTimeout(timer);
      await inFlight;
    },
    onBall(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
