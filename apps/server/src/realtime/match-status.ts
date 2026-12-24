// The match_status message (24 Dec): {"type":"match_status","status","resumesAt"}, with the
// same status and resumesAt as GET /api/matches. server.ts sends it when a break starts (after
// the ball that ends innings 1 or the match) and when play resumes (just before the first
// ball after the break). The simulate route sends it after an admin's stop, start or reset.
import type { MatchSummary } from '../matches/views.js';
import type { MatchBreak } from '../sim/breaks.js';
import type { OutgoingMessage } from './hub.js';

export function matchStatusMessage(current: MatchBreak | null): OutgoingMessage {
  return {
    type: 'match_status',
    status: current?.status ?? 'live',
    resumesAt: current?.resumesAt.toISOString() ?? null,
  };
}

// After an admin's stop, start or reset: the match as GET /api/matches now shows it. Stopped
// tells the page to show "Match paused" instead of waiting for balls that won't come; start
// and reset show live, or the break the match is in.
export function summaryStatusMessage(
  match: Pick<MatchSummary, 'status' | 'resumesAt'>,
): OutgoingMessage {
  return { type: 'match_status', status: match.status, resumesAt: match.resumesAt };
}
