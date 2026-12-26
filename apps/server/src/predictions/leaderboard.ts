// The leaderboard (FR-LB-01): every fan with a scored prediction, by total points over all
// cycles of the match, top 50. GET /api/matches/:id/leaderboard and the live "leaderboard"
// message after each scored over both read it through one LeaderboardCache (server.ts), so the
// two can never differ.
import type { Pool } from 'pg';

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number; // scored predictions only
  exact: number; // predictions that earned 10 (the right bucket)
  close: number; // predictions that earned 3 (an adjacent bucket)
}

const TOP = 50;

// Competition ranking (pure): equal totals share a rank, and the next total's rank skips the
// places they took (1, 2, 2, 4). `sorted` must already be in leaderboard order, highest first.
export function withRanks<T extends { points: number }>(
  sorted: readonly T[],
): ({ rank: number } & T)[] {
  let rank = 0;
  let previous: number | null = null;
  return sorted.map((entry, index) => {
    if (entry.points !== previous) {
      // Not level with the fan above: the rank is this place in the list (1-based).
      rank = index + 1;
      previous = entry.points;
    }
    return { rank, ...entry };
  });
}

interface LeaderboardRow {
  user_id: string;
  name: string;
  points: number;
  predictions: number;
  exact: number;
  close: number;
}

// null = unknown match.
export async function leaderboardFor(
  pool: Pool,
  matchId: string,
): Promise<LeaderboardEntry[] | null> {
  const match = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
  if (match.rowCount === 0) {
    return null;
  }
  // Only scored predictions count (points IS NOT NULL). Unscored ones (the over is still to
  // come, or void: its innings ended first or the cycle was reset) add nothing and are not
  // counted, so a void prediction costs nothing. Ties are listed by name, then by id: a stable
  // order that never changes between two reads.
  const { rows } = await pool.query<LeaderboardRow>(
    `SELECT u.id AS user_id, u.name,
            SUM(p.points)::int AS points,
            COUNT(*)::int AS predictions,
            (COUNT(*) FILTER (WHERE p.points = 10))::int AS exact,
            (COUNT(*) FILTER (WHERE p.points = 3))::int AS close
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.points IS NOT NULL
     GROUP BY u.id, u.name
     ORDER BY SUM(p.points) DESC, u.name, u.id
     LIMIT $2`,
    [matchId, TOP],
  );
  return withRanks(
    rows.map((row) => ({
      userId: row.user_id,
      name: row.name,
      points: row.points,
      predictions: row.predictions,
      exact: row.exact,
      close: row.close,
    })),
  );
}

// The leaderboard of each match kept in memory (26 Dec), so GET /leaderboard reads the database
// once per scored over instead of once per request. Exact, not a time-based cache: points
// change only when the simulator scores an over (score-over.ts sets predictions.points), and
// live.ts calls overScored after that over's COMMIT, before over_scored goes out. A new
// prediction has no points yet, and a reset changes none. (A change written straight to the
// table, by hand, shows after the next scored over.)
// - One read at a time per match: gets that arrive together share it (the promise is kept).
// - A read that began before overScored is dropped from the map, so it can't outlive it.
// - An unknown match (null) and a failed read are not kept: the next get reads again, and
//   made-up match ids can't fill the map.
export interface LeaderboardCache {
  get(matchId: string): Promise<LeaderboardEntry[] | null>;
  // An over of this match was scored and committed: the next get reads the database again.
  overScored(matchId: string): void;
}

export function createLeaderboardCache(
  load: (matchId: string) => Promise<LeaderboardEntry[] | null>,
): LeaderboardCache {
  const kept = new Map<string, Promise<LeaderboardEntry[] | null>>();
  // Only if it is still the read kept for that match (overScored may have replaced it).
  function forget(matchId: string, read: Promise<LeaderboardEntry[] | null>): void {
    if (kept.get(matchId) === read) {
      kept.delete(matchId);
    }
  }
  return {
    get(matchId) {
      const known = kept.get(matchId);
      if (known !== undefined) {
        return known;
      }
      const read = load(matchId);
      kept.set(matchId, read);
      // Handles the rejection for the map only; the caller still gets the error from `read`.
      read.then(
        (leaderboard) => {
          if (leaderboard === null) {
            forget(matchId, read);
          }
        },
        () => {
          forget(matchId, read);
        },
      );
      return read;
    },
    overScored(matchId) {
      kept.delete(matchId);
    },
  };
}
