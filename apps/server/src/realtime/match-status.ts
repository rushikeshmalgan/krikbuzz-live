// The match_status message (24 Dec): {"type":"match_status","status","resumesAt"}, with the
// same status and resumesAt as GET /api/matches. server.ts sends it when a break starts (after
// the ball that ends innings 1 or the match) and when play resumes (just before the first
// ball after the break).
import type { MatchBreak } from '../sim/breaks.js';
import type { OutgoingMessage } from './hub.js';

export function matchStatusMessage(current: MatchBreak | null): OutgoingMessage {
  return {
    type: 'match_status',
    status: current?.status ?? 'live',
    resumesAt: current?.resumesAt.toISOString() ?? null,
  };
}
