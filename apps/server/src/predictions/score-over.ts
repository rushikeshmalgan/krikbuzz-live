// The T-010 scoring hook (the simulator's onOverComplete). It runs inside the transaction of
// an over's last ball (the 6th legal ball, or the ball that ends the innings mid-over), so the
// ball and its over's scoring are saved together or not at all (DB_SCHEMA "Insert a ball",
// steps 4 to 6): a crash can never leave a completed over unscored.
import type { OverCompleteContext, OverScored } from '../sim/simulator.js';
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
