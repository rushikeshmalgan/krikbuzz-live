// T-010 scoring of an over's last ball (the 6th legal ball, or the ball that ends the innings
// mid-over), in one of two ways; either way the ball and its over's scoring are saved together
// or not at all (DB_SCHEMA "Insert a ball", steps 4 to 6): a crash can never leave a completed
// over unscored.
// - scoreInStatement: in the ball's own statement, one round trip. The usual way (23 Dec).
// - scoreOver (the simulator's onOverComplete): inside the transaction of the locked path,
//   for an over's last ball whose runs the simulator doesn't know (see bowlFromKnown in
//   sim/simulator.ts).
import {
  BALL_CTES,
  type InStatementScoring,
  type OverCompleteContext,
  type OverScored,
} from '../sim/simulator.js';
import { bucketFor, pointsFor } from './scoring.js';

// Claim the over, then score its predictions only if this claim inserted the row: one
// statement, so one round trip (the over's last ball is broadcast only after the commit).
// - ON CONFLICT DO NOTHING is the "exactly once": if the over is already in scored_overs (a
//   second run of the hook, a deploy overlap), nothing is inserted, `claimed` is empty and the
//   UPDATE changes no row. A run racing another waits for it, then finds the row: same result.
// - `points IS NULL` too, so a scored prediction is never scored again.
// - $7 to $9 are what a "0-5", a "6-10" and an "11+" prediction earn for this over, worked out
//   by pointsFor in code; SQL only looks the bucket up.
// The same pattern as WRITE_BALL in sim/simulator.ts: a data-modifying CTE that does its work
// only if the one before it returned a row.
const CLAIM_AND_SCORE = `
  WITH claimed AS (
    INSERT INTO scored_overs (match_id, cycle, innings, over_no, runs, bucket)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT DO NOTHING
    RETURNING over_no
  ), scored AS (
    UPDATE predictions
    SET points = CASE bucket WHEN '0-5' THEN $7::smallint
                             WHEN '6-10' THEN $8::smallint
                             WHEN '11+' THEN $9::smallint END
    WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no = $4 AND points IS NULL
      AND EXISTS (SELECT 1 FROM claimed)
  )
  SELECT over_no FROM claimed`;

// Returns what it scored, or null if the over had been scored already.
export async function scoreOver({
  client,
  matchId,
  cycle,
  innings,
  over,
}: OverCompleteContext): Promise<OverScored | null> {
  // Every run the batting side scored in the over, extras included. The ball just stored is
  // counted too (same transaction); after a mid-over innings end, the part bowled is the over.
  const total = await client.query<{ runs: number }>(
    `SELECT COALESCE(SUM(runs + extras), 0)::int AS runs FROM balls
     WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no = $4`,
    [matchId, cycle, innings, over],
  );
  const runs = total.rows[0]?.runs ?? 0;
  const bucket = bucketFor(runs);

  const claimed = await client.query(CLAIM_AND_SCORE, [
    matchId,
    cycle,
    innings,
    over,
    runs,
    bucket,
    pointsFor('0-5', bucket),
    pointsFor('6-10', bucket),
    pointsFor('11+', bucket),
  ]);
  return claimed.rows.length === 0 ? null : { innings, over, runs, bucket };
}

// An over's last ball and its over's scoring in ONE statement: the ball's three CTEs
// (BALL_CTES, WRITE_BALL's $1 to $20), then CLAIM_AND_SCORE's two with every parameter moved
// up by 20 ($21 to $29). `claimed` selects FROM moved, so the guard holds for the whole
// statement: if the match changed and no ball is stored, no over is claimed or scored.
// - The over's runs ($25) come from the simulator, which adds up the balls it stored; this
//   ball is not in `balls` yet for this statement, so it couldn't SUM them.
// - The statement sees the predictions as they were when it began, even if it then waits for
//   a prediction holding the match row. Enough after the over's first delivery: every
//   prediction for the over was saved before that delivery. For a ball that opens and ends
//   its over, the simulator takes the match row's lock first, in a statement of its own, so
//   this one begins after any prediction it waited for (lockThenWrite in sim/simulator.ts).
// - Returns the stored ball, plus over_scored: true if this statement claimed the over.
const BALL_AND_CLAIM_AND_SCORE = `
  WITH ${BALL_CTES}, claimed AS (
    INSERT INTO scored_overs (match_id, cycle, innings, over_no, runs, bucket)
    SELECT $21, $22, $23, $24, $25, $26 FROM moved
    ON CONFLICT DO NOTHING
    RETURNING over_no
  ), scored AS (
    UPDATE predictions
    SET points = CASE bucket WHEN '0-5' THEN $27::smallint
                             WHEN '6-10' THEN $28::smallint
                             WHEN '11+' THEN $29::smallint END
    WHERE match_id = $21 AND cycle = $22 AND innings = $23 AND over_no = $24 AND points IS NULL
      AND EXISTS (SELECT 1 FROM claimed)
  )
  SELECT stored.*, EXISTS (SELECT 1 FROM claimed) AS over_scored FROM stored`;

export const scoreInStatement: InStatementScoring = {
  sql: BALL_AND_CLAIM_AND_SCORE,
  forOver({ matchId, cycle, innings, over, runs }) {
    const bucket = bucketFor(runs);
    return {
      params: [
        matchId,
        cycle,
        innings,
        over,
        runs,
        bucket,
        pointsFor('0-5', bucket),
        pointsFor('6-10', bucket),
        pointsFor('11+', bucket),
      ],
      scored: { innings, over, runs, bucket },
    };
  },
};
