import { BALLS_PER_OVER, DEMO_OVERS, runsNeeded, type Ball, type Match } from './match';

export const buckets = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof buckets)[number];
export type Over = { cycle: number; innings: 1 | 2; over: number };
export type ScoredOver = Over & { runs: number; bucket: Bucket };
export type PickResult = Over & { id: string; bucket: Bucket };

export function nextOver(balls: Ball[], match: Match): Over | null {
  const last = balls.at(-1);
  // The two REST requests can straddle a delivery. Wait for catch-up if
  // the summary has seen a newer ball that may already have locked an over.
  if (match.lastSeq > (last?.seq ?? 0)) return null;
  if (!last || match.cycle > last.cycle) return { cycle: match.cycle, innings: 1, over: 1 };

  // Even a wide or no-ball locks the current over before its first legal ball.
  const { cycle, innings, over, ballInOver, score } = last;
  const needed = runsNeeded(balls);
  const allOut = score.wickets === 10;
  if (innings === 1 && (allOut || over === DEMO_OVERS)) {
    return { cycle, innings: 2, over: 1 };
  }
  const oversDone = over === DEMO_OVERS && ballInOver === BALLS_PER_OVER;
  if (allOut || oversDone || (needed !== null && needed <= 0)) {
    return { cycle: cycle + 1, innings: 1, over: 1 };
  }
  return over < DEMO_OVERS ? { cycle, innings, over: over + 1 } : null;
}

// After a 409 OVER_LOCKED for `locked`: the server has bowled that over's first ball before the
// feed showed it, so offer the over after it instead of waiting for the ball to arrive.
export function skipLocked(target: Over | null, locked: Over | undefined): Over | null {
  if (!target || !locked) return target;
  const same =
    target.cycle === locked.cycle &&
    target.innings === locked.innings &&
    target.over === locked.over;
  if (!same) return target;
  if (locked.over < DEMO_OVERS) return { ...locked, over: locked.over + 1 };
  // The chase's final over has started: nothing is left to pick in this game.
  return locked.innings === 1 ? { cycle: locked.cycle, innings: 2, over: 1 } : null;
}

export function pointsFor(pick: Bucket, result: Bucket): number {
  if (pick === result) return 10;
  return Math.abs(buckets.indexOf(pick) - buckets.indexOf(result)) === 1 ? 3 : 0;
}
