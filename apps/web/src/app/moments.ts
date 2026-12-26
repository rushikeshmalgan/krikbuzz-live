import { resultLine } from './break-notice';
import { BALLS_PER_OVER, DEMO_OVERS, inningsEnded, type Ball, type Match } from './match';

// Breaks are 0 by default (the brief asks for a ball at least every 3 s), so innings 2 and the
// next match start at once and nothing pauses to say what happened. A card says it instead.
export type MomentCard = { kind: 'innings' | 'result'; text: string };

// How long a card stays, unless the fan closes it.
export const MOMENT_CARD_MS = 10_000;

// The card for the newest ball when it ends innings 1 or the match: the score and the chase,
// or the result (resultLine, as the break notice says it). Only for a ball this page saw
// arrive, never for the first balls it loads (`before` is empty then), so a fresh load in
// mid-innings, or just after an innings ended, shows none. teamA bats first, as in resultLine.
export function momentCard(match: Match, before: Ball[], after: Ball[]): MomentCard | null {
  const seen = before.at(-1);
  const ball = after.at(-1);
  if (!seen || !ball || ball.seq <= seen.seq) return null;
  if (ball.innings === 1) {
    if (!inningsEnded(after, 1)) return null;
    const { runs, wickets } = ball.score;
    const total = wickets === 10 ? `all out for ${runs}` : `${runs}/${wickets}`;
    const chase = `${match.teamB} need ${runs + 1} off ${DEMO_OVERS * BALLS_PER_OVER}`;
    return { kind: 'innings', text: `Innings over · ${match.teamA} ${total} · ${chase}` };
  }
  if (!inningsEnded(after, 2)) return null;
  const result = resultLine(match, after);
  return result ? { kind: 'result', text: `${result} · next match starting` } : null;
}
