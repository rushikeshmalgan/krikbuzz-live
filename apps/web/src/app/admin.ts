import { api, ApiError, type Session } from './api';
import type { Match } from './match';

// The admin bar: POST /api/matches/:id/simulate with { action }. The server checks the role
// (403 for a fan); the bar is only hidden from fans so they don't see buttons they can't use.
export const simulateActions = ['start', 'stop', 'reset'] as const;
export type SimulateAction = (typeof simulateActions)[number];

export function isAdmin(session: Session | null) {
  return session?.user.role === 'admin';
}

// Stop and Reset change the match for every fan watching, so the admin confirms them first.
export function confirmQuestion(action: SimulateAction) {
  if (action === 'stop')
    return 'Stop the match? No balls are bowled for anyone until you press Start.';
  if (action === 'reset')
    return 'Reset the match? A new match starts from the first ball, for everyone.';
  return null;
}

// The status comes from the feed (match_status messages). Start on a live match or Stop on a
// stopped one would change nothing, so those buttons are off. Start in a break begins play now.
export function canRun(action: SimulateAction, status: Match['status']) {
  if (action === 'start') return status !== 'live';
  if (action === 'stop') return status !== 'stopped';
  return true;
}

export type AdminOutcome =
  { kind: 'done'; message: string } | { kind: 'signed-out' } | { kind: 'error'; message: string };

const DONE: Record<SimulateAction, string> = {
  start: 'Match started.',
  stop: 'Match stopped.',
  reset: 'Match reset: a new match has started.',
};

const RETRY = 'Couldn’t change the match. Try again.';

export async function runAction(
  session: Session,
  matchId: string,
  action: SimulateAction,
): Promise<AdminOutcome> {
  try {
    // Fans hear the new status from the server's match_status message, so the response's
    // match isn't needed here: the pill and the Paused banner follow the feed as for everyone.
    await api(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
      token: session.token,
      body: { action },
    });
    return { kind: 'done', message: DONE[action] };
  } catch (error) {
    if (error instanceof ApiError) {
      // api() has already told the account, which shows Sign in again.
      if (error.status === 401) return { kind: 'signed-out' };
      // 403 (not an admin), 400 (a bad action) and 404 (no such match): the server's words.
      if ([400, 403, 404].includes(error.status)) return { kind: 'error', message: error.message };
    }
    // A server error or no connection: no internals, just a retry.
    return { kind: 'error', message: RETRY };
  }
}
