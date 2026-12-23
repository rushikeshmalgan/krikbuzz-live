// The simulator's database side: one ball = one transaction (DB_SCHEMA "Insert a ball"),
// and the loop that bowls a ball every intervalMs whether or not anyone is watching.
//
// Hooks for later tasks:
// - onOverComplete (T-010 scoring): runs INSIDE the transaction of an over's last ball,
//   so a ball and its over's scoring are saved together or not at all.
// - onBall listeners (T-007 WebSocket hub, T-014 AI commentary): run AFTER the commit,
//   so nobody hears about a ball the database doesn't have.
// Every ball is stored with a template commentary line; T-014 may replace it later.
import type { Pool, PoolClient } from 'pg';
import { BALL_COLUMNS, toBall, type Ball, type BallRow } from '../matches/views.js';
import { templateCommentary } from './commentary.js';
import { bowl, parseState, pickOutcome, type MatchSetup, type Outcome } from './engine.js';
import { teamSheet } from './teams.js';

export interface BallEvent {
  ball: Ball;
  overComplete: boolean;
  inningsComplete: boolean;
  matchComplete: boolean;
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
  onOverComplete?: (context: OverCompleteContext) => Promise<void>;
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

interface LockedMatch {
  team_a: string;
  team_b: string;
  status: string;
  cycle: number;
  overs_per_innings: number;
  state: unknown;
}

// Logs the error's type and SQLSTATE code only. The message is left out on purpose:
// a connection error can name the database host or user, which come from DATABASE_URL.
function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const code = 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : '';
  return `${error.name}${code}`;
}

export function createSimulator({
  pool,
  matchId,
  intervalMs,
  chooseOutcome = () => pickOutcome(Math.random),
  onOverComplete = () => Promise.resolve(),
}: SimulatorOptions): Simulator {
  const listeners = new Set<BallListener>();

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

  async function bowlInTransaction(client: PoolClient): Promise<BallEvent | null> {
    // FOR UPDATE locks the match row until COMMIT: a second simulator (a deploy overlap)
    // or /simulate waits here, so the state can never be read twice and forked.
    const { rows } = await client.query<LockedMatch>(
      `SELECT team_a, team_b, status, cycle, overs_per_innings, state
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId],
    );
    const match = rows[0];
    if (match === undefined || match.status !== 'live') {
      return null;
    }

    const setup: MatchSetup = {
      oversPerInnings: match.overs_per_innings,
      teams: [teamSheet(match.team_a), teamSheet(match.team_b)],
    };
    const before = parseState(match.state);
    const result = bowl(before, chooseOutcome(), setup);
    const { ball } = result;
    const commentary = templateCommentary(before, result, setup);
    // The last ball of a cycle still belongs to it; the match moves on to the next one.
    const nextCycle = result.matchComplete ? match.cycle + 1 : match.cycle;

    const updated = await client.query<{ last_seq: string }>(
      `UPDATE matches SET last_seq = last_seq + 1, cycle = $2, state = $3, updated_at = now()
       WHERE id = $1 RETURNING last_seq`,
      [matchId, nextCycle, JSON.stringify(result.next)],
    );
    const seq = updated.rows[0]?.last_seq;
    if (seq === undefined) {
      throw new Error('The match row disappeared while it was locked');
    }

    // The template line goes in with the ball, so every ball has commentary from the start.
    const inserted = await client.query<BallRow>(
      `INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs,
                          extras, extra_type, wicket, batter, bowler, score_runs, score_wkts,
                          commentary, commentary_source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'template')
       RETURNING ${BALL_COLUMNS}`,
      [
        matchId,
        seq,
        match.cycle,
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
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) {
      throw new Error('INSERT ... RETURNING returned no row');
    }

    if (result.overComplete) {
      await onOverComplete({
        client,
        matchId,
        cycle: match.cycle,
        innings: ball.innings,
        over: ball.over,
      });
    }
    if (result.matchComplete) {
      // Retention: keep the cycle that just ended and the new one (DB_SCHEMA "Retention").
      await client.query('DELETE FROM balls WHERE match_id = $1 AND cycle < $2', [
        matchId,
        nextCycle - 1,
      ]);
    }

    return {
      ball: toBall(row),
      overComplete: result.overComplete,
      inningsComplete: result.inningsComplete,
      matchComplete: result.matchComplete,
    };
  }

  async function tick(): Promise<BallEvent | null> {
    const client = await pool.connect();
    let event: BallEvent | null;
    try {
      await client.query('BEGIN');
      event = await bowlInTransaction(client);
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

    if (event !== null) {
      notify(event);
    }
    return event;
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
