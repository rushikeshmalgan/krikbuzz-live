import type { Ball, Match } from './match';

// The notice shown during a break between play. The server says when the next ball is due
// (resumesAt, from GET /api/matches and the match_status message); null outside a break.
export function breakNotice(match: Match, balls: Ball[], now: number): string | null {
  const left = match.resumesAt ? Date.parse(match.resumesAt) - now : Number.NaN;
  if (!(left > 0)) return null;
  if (match.status === 'upcoming') {
    // The finished game's result first, when its balls are still loaded.
    const result = resultLine(match, balls);
    const countdown = `in ${clock(left)} · predict over 1 now`;
    return result ? `${result} · next match ${countdown}` : `Next match ${countdown}`;
  }
  if (match.status !== 'innings_break') return null;
  // Innings 1's last ball has its total; the match's target is only as fresh as its load.
  const first = balls.findLast((ball) => ball.innings === 1);
  const target = first ? first.score.runs + 1 : match.target;
  const resumes = `play resumes in ${clock(left)}`;
  return target == null
    ? `Innings break · ${resumes}`
    : `Innings break · target ${target} · ${resumes}`;
}

// The finished game's result, from its balls: the chase's last ball against innings 1's total
// (10 wickets an innings, as the simulator plays). null unless both innings of one game are
// loaded and the last ball is the chase's.
export function resultLine(match: Match, balls: Ball[]): string | null {
  const last = balls.at(-1);
  const first = balls.findLast((ball) => ball.innings === 1);
  if (!last || last.innings !== 2 || !first || first.cycle !== last.cycle) return null;
  const target = first.score.runs + 1;
  const { runs, wickets } = last.score;
  if (runs >= target) {
    const spare = 10 - wickets;
    return `${match.teamB} won by ${spare} wicket${spare === 1 ? '' : 's'}`;
  }
  if (runs === target - 1) return 'Match tied';
  const margin = target - 1 - runs;
  return `${match.teamA} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

// Whole seconds left, rounded up, as m:ss.
function clock(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
