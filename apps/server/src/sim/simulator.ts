// The simulator's database side, and the loop that bowls a ball every intervalMs whether or
// not anyone is watching.
//
// A ball is normally ONE SQL statement (DB_SCHEMA "Insert a ball"): every statement costs a
// network round trip to the database, and fans wait for all of them. The simulator keeps the
// match as its last ball left it (`known`), works out the next ball in memory and writes it
// with WRITE_BALL. That statement only applies if the match is still live and at the
// remembered last_seq and cycle; if anyone else changed it (/simulate, or a second instance
// during a deploy overlap), it changes nothing and the ball takes the locked path instead:
// a transaction that reads the match under SELECT ... FOR UPDATE. The locked path also bowls
// the first ball, and an over's last ball when a scoring hook is set.
//
// Hooks for later tasks:
// - onOverComplete (T-010 scoring): runs INSIDE the transaction of an over's last ball,
//   so a ball and its over's scoring are saved together or not at all. What it scored
//   reaches the listeners as BallEvent.overScored.
// - onBall listeners (T-007 WebSocket hub, T-014 AI commentary): run AFTER the commit,
//   so nobody hears about a ball the database doesn't have.
// Every ball is stored with a template commentary line; T-014 may replace it later.
import type { Pool, PoolClient } from 'pg';
import { errorLabel } from '../log.js';
import { BALL_COLUMNS, toBall, type Ball, type BallRow } from '../matches/views.js';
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

// What the scoring hook (T-010) scored in a ball's transaction: the over, its runs (extras
// included) and its bucket.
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
  // The over this ball's transaction scored; null if it scored none (not an over's last ball,
  // no hook, or the over had been scored already).
  overScored: OverScored | null;
}

export type BallListener = (event: BallEvent) => void;

export interface OverCompleteContext {
  client: PoolClient; // the ball's transaction: use it, not the pool
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
}

export interface SimulatorOptions {
  pool: Pool;
  matchId: string;
  intervalMs: number;
  // Tests script outcomes; the live loop picks them at random.
  chooseOutcome?: () => Outcome;
  // When set, an over's last ball takes the locked path, whose transaction runs this. It
  // returns what it scored, or null if nothing.
  onOverComplete?: (context: OverCompleteContext) => Promise<OverScored | null>;
}

export interface Simulator {
  // Bowls one ball. Resolves null (and stores nothing) if the match is stopped or unknown.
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
}

interface LockedMatch {
  team_a: string;
  team_b: string;
  status: string;
  cycle: number;
  last_seq: string;
  overs_per_innings: number;
  state: unknown;
}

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
const WRITE_BALL = `
  WITH moved AS (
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
    -- Retention: keep the cycle that just ended and the new one (DB_SCHEMA "Retention").
    DELETE FROM balls
    WHERE $20 AND match_id = $1 AND cycle < $3 AND EXISTS (SELECT 1 FROM moved)
  )
  SELECT * FROM stored`;

function knownFrom(row: LockedMatch): KnownMatch {
  return {
    setup: {
      oversPerInnings: row.overs_per_innings,
      teams: [teamSheet(row.team_a), teamSheet(row.team_b)],
    },
    cycle: row.cycle,
    lastSeq: row.last_seq,
    state: parseState(row.state),
  };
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
}: SimulatorOptions): Simulator {
  const listeners = new Set<BallListener>();
  // The match as this simulator's latest stored ball left it; null = read it under the lock.
  let known: KnownMatch | null = null;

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
    if (known === null || Number(row.seq) > Number(known.lastSeq)) {
      known = {
        setup: planned.from.setup,
        cycle: planned.nextCycle,
        lastSeq: row.seq,
        state: planned.result.next,
      };
    }
    const event: BallEvent = {
      ball: toBall(row),
      overComplete: planned.result.overComplete,
      inningsComplete: planned.result.inningsComplete,
      matchComplete: planned.result.matchComplete,
      overScored,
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
    const { rows } = await client.query<LockedMatch>(
      `SELECT team_a, team_b, status, cycle, last_seq, overs_per_innings, state
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId],
    );
    const match = rows[0];
    if (match === undefined || match.status !== 'live') {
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
      // Stopped or unknown: nothing to remember, so the next ball reads the match again.
      known = null;
      return null;
    }
    return stored(result.planned, result.row, result.overScored);
  }

  async function tick(): Promise<BallEvent | null> {
    // The ball is bowled now: this moment, on this server's clock, is its createdAt.
    const createdAt = new Date();
    const outcome = chooseOutcome();
    try {
      const from = known;
      if (from !== null) {
        const planned = planBall(from, outcome, createdAt);
        // A scoring hook must run inside the ball's transaction, which the locked path has.
        if (!(planned.result.overComplete && onOverComplete !== undefined)) {
          const { rows } = await pool.query<BallRow>(WRITE_BALL, writeParams(matchId, planned));
          const row = rows[0];
          if (row !== undefined) {
            // Not an over's last ball with a hook set, so there is nothing scored.
            return stored(planned, row, null);
          }
          // No row: the match changed since our last ball. Read it again, under the lock.
        }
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
      // Start-to-start timing: the gap between balls stays intervalMs however long a tick took.
      schedule(Math.max(0, intervalMs - (Date.now() - startedAt)));
    }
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
