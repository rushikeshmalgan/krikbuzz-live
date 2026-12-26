// SQL for the matches routes (parameterised only).
import type { Pool } from 'pg';
import type { Breaks } from '../sim/breaks.js';
import type { SimulateAction } from './schemas.js';
import {
  BALL_COLUMNS,
  MATCH_COLUMNS,
  toBall,
  toMatchSummary,
  type Ball,
  type BallRow,
  type MatchRow,
  type MatchSummary,
} from './views.js';

// `breaks` are the server's PRE_MATCH_MS and INNINGS_BREAK_MS: a match in one shows it.
export async function listMatches(pool: Pool, breaks: Breaks): Promise<MatchSummary[]> {
  const { rows } = await pool.query<MatchRow>(`SELECT ${MATCH_COLUMNS} FROM matches ORDER BY id`);
  return rows.map((row) => toMatchSummary(row, breaks));
}

// null = unknown match. Every ball after `since`, in one response with no LIMIT
// (brief: "every ball after seq"). With 3 hours kept (since 26 Dec; 24 before), since=0 is
// at most about 4,320 balls, about 1.6 MB of JSON (about 370 bytes a ball, measured live on
// 26 Dec). The web app asks only for its last 200 balls.
export async function ballsSince(
  pool: Pool,
  matchId: string,
  since: number,
): Promise<Ball[] | null> {
  const match = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
  if (match.rowCount === 0) {
    return null;
  }
  const { rows } = await pool.query<BallRow>(
    `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq`,
    [matchId, since],
  );
  return rows.map(toBall);
}

// null = unknown match. The UPDATE locks the match row, so a ball being stored finishes
// first. The next ball sees the new status or state: the simulator's one-statement write
// applies only to a live match at the last_seq and cycle it remembers, and otherwise the
// ball reads the match again under SELECT ... FOR UPDATE.
export async function applySimulateAction(
  pool: Pool,
  matchId: string,
  action: SimulateAction,
  breaks: Breaks,
): Promise<MatchSummary | null> {
  if (action !== 'reset') {
    const status = action === 'start' ? 'live' : 'stopped';
    const { rows } = await pool.query<MatchRow>(
      `UPDATE matches SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${MATCH_COLUMNS}`,
      [matchId, status],
    );
    const row = rows[0];
    return row === undefined ? null : toMatchSummary(row, breaks);
  }

  // Reset: a new cycle from innings 1, over 1 ('{}' = fresh state). last_seq is untouched,
  // so seq keeps counting. Predictions keep their old cycle; unscored ones stay void.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<MatchRow>(
      `UPDATE matches SET status = 'live', cycle = cycle + 1, state = '{}', updated_at = now()
       WHERE id = $1 RETURNING ${MATCH_COLUMNS}`,
      [matchId],
    );
    const row = rows[0];
    if (row !== undefined) {
      // The retention of a cycle's end (sim/simulator.ts): delete the balls bowled more than
      // 3 hours ago (since 26 Dec; 24 before). A reset is rare, so a plain filter on
      // created_at is cheap enough here.
      await client.query(
        "DELETE FROM balls WHERE match_id = $1 AND created_at < now() - interval '3 hours'",
        [matchId],
      );
    }
    await client.query('COMMIT');
    // '{}' is no break, so the reset match shows live.
    return row === undefined ? null : toMatchSummary(row, breaks);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
