// Scoreboard arithmetic (pure). Overs and run rate count legal deliveries only:
// wides and no-balls add runs but are not balls of the over.

// Legal balls bowled in an innings, from a 1-based over number and the legal balls
// bowled in that over (a ball row's over_no and ball_in_over, or the simulator state).
export function legalBallsInInnings(over: number, legalBallsInOver: number): number {
  return (over - 1) * 6 + legalBallsInOver;
}

// Cricket notation "<completed overs>.<legal balls in the current over>": 16 balls is "2.4".
export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

// Runs per over, rounded to 2 decimals; null before the first legal ball (no overs yet).
// runs * 600 / balls, rounded, then / 100 keeps the rounding on whole numbers
// (27 runs, 16 balls: 1012.5 rounds to 1013, so 10.13).
export function runRate(runs: number, legalBalls: number): number | null {
  if (legalBalls === 0) {
    return null;
  }
  return Math.round((runs * 600) / legalBalls) / 100;
}
