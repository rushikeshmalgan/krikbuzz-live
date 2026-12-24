// Breaks without balls (24 Dec): PRE_MATCH_MS after a cycle's result, before the new
// cycle's first ball, and INNINGS_BREAK_MS after innings 1, before innings 2.
//
// Nothing extra is stored for a break, so there is no new column and no migration. The match
// row already says when one is on. The ball that ends innings 1, or the match, saves the state
// for the start of the next innings (over 1, nothing bowled yet), and that ball's createdAt is
// when the break began. The seed and /simulate reset save '{}' instead, so a reset starts at
// once, with no break. GET /api/matches and the simulator both read the break this way, so a
// restarted server, or a second instance during a deploy, keeps the same break.
import { parseState } from './engine.js';

export interface Breaks {
  preMatchMs: number;
  inningsBreakMs: number;
}

// The match status during a break, in GET /api/matches and the match_status message.
export type BreakStatus = 'upcoming' | 'innings_break';

export interface MatchBreak {
  status: BreakStatus;
  // When the next ball is due.
  resumesAt: Date;
}

// The simulator's default: tests that bowl whole matches with tick() never wait.
export const NO_BREAKS: Breaks = { preMatchMs: 0, inningsBreakMs: 0 };

function breakFrom(status: BreakStatus, from: Date, ms: number): MatchBreak | null {
  return ms > 0 ? { status, resumesAt: new Date(from.getTime() + ms) } : null;
}

// The break a ball starts, from the engine's flags for it; null if none. The result ball also
// ends innings 2, so matchComplete is checked first.
export function breakAfterBall(
  ball: { inningsComplete: boolean; matchComplete: boolean },
  createdAt: Date,
  breaks: Breaks,
): MatchBreak | null {
  if (ball.matchComplete) {
    return breakFrom('upcoming', createdAt, breaks.preMatchMs);
  }
  if (ball.inningsComplete) {
    return breakFrom('innings_break', createdAt, breaks.inningsBreakMs);
  }
  return null;
}

function isEmptyObject(json: unknown): boolean {
  return typeof json === 'object' && json !== null && Object.keys(json).length === 0;
}

// The break the match is in at `now`, from matches.state and its last ball's createdAt; null
// when play is on or due. Innings 1 at its start with a saved state means a result ball wrote
// it (the new cycle's fresh state); innings 2 at its start means innings 1's last ball did.
export function breakAt(
  state: unknown,
  lastBallAt: Date | null,
  breaks: Breaks,
  now: Date,
): MatchBreak | null {
  if (lastBallAt === null || isEmptyObject(state)) {
    return null;
  }
  const next = parseState(state);
  if (next.over !== 1 || next.deliveriesInOver !== 0) {
    return null; // an innings under way
  }
  const current =
    next.innings === 1
      ? breakFrom('upcoming', lastBallAt, breaks.preMatchMs)
      : breakFrom('innings_break', lastBallAt, breaks.inningsBreakMs);
  return current !== null && current.resumesAt > now ? current : null;
}
