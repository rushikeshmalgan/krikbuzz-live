// SQL for predictions (parameterised only): the lock check and the insert, in one
// transaction (DB_SCHEMA "Prediction insert").
import pg, { type Pool, type PoolClient } from 'pg';
import { AppError } from '../http/errors.js';
import { parseState } from '../sim/engine.js';
import { isOverOpen, type OverRef } from './lock.js';
import type { Bucket } from './schemas.js';

export interface PredictionInput extends OverRef {
  matchId: string;
  userId: string;
  bucket: Bucket;
}

// The API shape (API_SPEC: { "id", "innings", "over", "bucket", "points" }).
export interface Prediction {
  id: string;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null; // null until the over is scored (T-010)
}

interface PredictionRow {
  id: string;
  innings: number;
  over_no: number;
  bucket: Bucket;
  points: number | null;
}

// FR-PRED-02: one prediction per fan per over per cycle, decided by the UNIQUE constraint
// (Postgres' default name for it), not by a check before the insert. Two requests at the same
// time both pass the lock check, but only one insert can succeed: the other waits for it and
// then fails with 23505 (unique violation).
const ONE_PER_OVER = 'predictions_user_id_match_id_cycle_innings_over_no_key';

// A token can outlive its user: it stays valid until it expires, even if the account is
// deleted. The foreign key on predictions.user_id then refuses the insert (23503). That is an
// authentication problem, not a server error: the same 401 as a missing or invalid token.
const USER_EXISTS = 'predictions_user_id_fkey';

// Why a prediction can never be saved after its over's first ball:
//
// The simulator stores an ordinary ball with ONE autocommit statement (WRITE_BALL in
// sim/simulator.ts). Its first step is `UPDATE matches SET last_seq = ..., state = ...` on this
// same match row, and that UPDATE locks the row until the statement commits. FOR SHARE
// conflicts with that lock, so the two take turns on the row:
// - Prediction first: we hold the FOR SHARE lock until our COMMIT, so the ball's UPDATE waits
//   for us. What we checked stays true until the prediction is saved; the ball comes after.
// - Ball first: our SELECT waits until the ball's statement commits. A locking SELECT then
//   returns the row as the ball left it (Postgres moves on to the newest version of a row it
//   had to wait for), so we see deliveriesInOver > 0 and refuse the over.
// A plain SELECT would not wait in the second case: it would read the state from before the
// ball and could save the prediction after the ball. FOR KEY SHARE would not do either: it
// doesn't conflict with an UPDATE that leaves the key alone, so the ball would not wait in the
// first case (the match_id foreign key check takes exactly that weaker lock, so it is no help).
// The simulator's locked path (SELECT ... FOR UPDATE, then the same statement), the statement
// that stores an over's last ball with its scoring (score-over.ts: the same UPDATE first) and
// /simulate conflict with FOR SHARE the same way. FOR SHARE locks don't conflict with each
// other, so predictions run side by side; a ball waits only for the predictions already
// holding the row.
async function insertUnderShareLock(
  client: PoolClient,
  input: PredictionInput,
): Promise<PredictionRow> {
  const { rows } = await client.query<{ cycle: number; state: unknown }>(
    'SELECT cycle, state FROM matches WHERE id = $1 FOR SHARE',
    [input.matchId],
  );
  const match = rows[0];
  if (match === undefined) {
    throw new AppError(404, 'NOT_FOUND', 'Match not found');
  }
  if (!isOverOpen(parseState(match.state), input)) {
    throw new AppError(409, 'OVER_LOCKED', 'Predictions for this over are closed');
  }
  // The cycle comes from the row we hold, so it can't change before the insert either.
  const inserted = await client.query<PredictionRow>(
    `INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, innings, over_no, bucket, points`,
    [input.userId, input.matchId, match.cycle, input.innings, input.over, input.bucket],
  );
  const row = inserted.rows[0];
  if (row === undefined) {
    throw new Error('INSERT ... RETURNING returned no row');
  }
  return row;
}

function isOnePerOverViolation(error: unknown): boolean {
  return (
    error instanceof pg.DatabaseError && error.code === '23505' && error.constraint === ONE_PER_OVER
  );
}

function isUnknownUser(error: unknown): boolean {
  return (
    error instanceof pg.DatabaseError && error.code === '23503' && error.constraint === USER_EXISTS
  );
}

export async function createPrediction(pool: Pool, input: PredictionInput): Promise<Prediction> {
  const client = await pool.connect();
  let row: PredictionRow;
  try {
    await client.query('BEGIN');
    row = await insertUnderShareLock(client, input);
    await client.query('COMMIT');
  } catch (error) {
    try {
      // Ends the transaction after a 404, a 409 or a failed insert, which frees the row.
      await client.query('ROLLBACK');
      client.release();
    } catch {
      // The connection itself is broken: release(true) discards it instead of reusing it.
      client.release(true);
    }
    if (isOnePerOverViolation(error)) {
      throw new AppError(409, 'ALREADY_PREDICTED', 'You have already predicted this over');
    }
    if (isUnknownUser(error)) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    throw error;
  }
  client.release();
  return {
    id: row.id,
    innings: row.innings,
    over: row.over_no,
    bucket: row.bucket,
    points: row.points,
  };
}
