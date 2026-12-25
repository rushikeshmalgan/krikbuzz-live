import type { Ball } from './match';

// How a delivery looks in the over strip: a dot ball is a hollow ring, 1-3 a plain figure, a
// four an accent ring, a six an accent disc, a wicket a red square (the stumps), and a wide or
// no-ball a small label. A wicket wins over everything; a wide or no-ball wins over its runs.
export type ChipKind = 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';

export function chipKind(ball: Pick<Ball, 'wicket' | 'extraType' | 'runs' | 'extras'>): ChipKind {
  if (ball.wicket) return 'wicket';
  if (ball.extraType === 'wide' || ball.extraType === 'noball') return 'extra';
  if (ball.runs === 6) return 'six';
  if (ball.runs === 4) return 'four';
  if (ball.runs === 0 && ball.extras === 0) return 'dot';
  return 'run';
}
