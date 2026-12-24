import type { Ball, Match } from './match';

// The notice shown during a break between play. The server says when the next ball is due
// (resumesAt, from GET /api/matches and the match_status message); null outside a break.
export function breakNotice(match: Match, balls: Ball[], now: number): string | null {
  const left = match.resumesAt ? Date.parse(match.resumesAt) - now : Number.NaN;
  if (!(left > 0)) return null;
  if (match.status === 'upcoming') return `Next match in ${clock(left)} · predict over 1 now`;
  if (match.status !== 'innings_break') return null;
  // Innings 1's last ball has its total; the match's target is only as fresh as its load.
  const first = balls.findLast((ball) => ball.innings === 1);
  const target = first ? first.score.runs + 1 : match.target;
  return target == null ? 'Innings break' : `Innings break · target ${target}`;
}

// Whole seconds left, rounded up, as m:ss.
function clock(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
