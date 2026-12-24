// upcoming and innings_break are the breaks between play: no ball until resumesAt.
export const matchStatuses = ['live', 'stopped', 'upcoming', 'innings_break'] as const;

export type Match = {
  id: string;
  cycle: number;
  teamA: string;
  teamB: string;
  status: (typeof matchStatuses)[number];
  lastSeq: number;
  // During a break: when the next ball is due (ISO). Updated by match_status messages.
  resumesAt?: string | null;
  target?: number | null;
  // Open sockets watching, at the time of GET /api/matches.
  viewers?: number;
};

export type Ball = {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  legal: boolean;
  runs: number;
  extras: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  wicket: boolean;
  batter: string;
  bowler: string;
  score: { runs: number; wickets: number; overs: string; runRate: number | null };
  commentary: string | null;
  commentarySource: 'ai' | 'template' | null;
};

export const BALLS_PER_OVER = 6;
export const DEMO_OVERS = 5;

// Both feeds are ordered. Keep the current game only, even when REST includes
// the previous game or a reconnect crosses a simulator reset.
export function appendBalls(history: Ball[], incoming: Ball[]): Ball[] {
  const next = history.slice();
  for (const ball of incoming) {
    const last = next.at(-1);
    if (last && ball.seq <= last.seq) continue;
    if (last && ball.cycle !== last.cycle) next.length = 0;
    next.push(ball);
  }
  return next;
}

export function runsNeeded(balls: Ball[]) {
  const last = balls.at(-1);
  if (last?.innings !== 2) return null;
  const first = balls.findLast((ball) => ball.innings === 1);
  return first ? first.score.runs + 1 - last.score.runs : null;
}

// Has this innings of the current game ended: all out, out of overs, or the chase won?
export function inningsEnded(balls: Ball[], innings: 1 | 2): boolean {
  const last = balls.at(-1);
  if (!last || last.innings < innings) return false;
  if (last.innings > innings) return true;
  const needed = runsNeeded(balls);
  return (
    last.score.wickets === 10 ||
    (last.over === DEMO_OVERS && last.ballInOver === BALLS_PER_OVER) ||
    (needed !== null && needed <= 0)
  );
}

export function chase(balls: Ball[]) {
  const last = balls.at(-1);
  const needed = runsNeeded(balls);
  if (!last || needed === null || needed <= 0 || last.score.wickets >= 10) return null;

  // over is one-based. ballInOver counts legal balls, even on a wide or no-ball.
  const bowled = (last.over - 1) * BALLS_PER_OVER + last.ballInOver;
  const remaining = DEMO_OVERS * BALLS_PER_OVER - bowled;
  if (remaining <= 0) return null;
  return { needed, remaining, requiredRate: (needed * BALLS_PER_OVER) / remaining };
}

export function thisOver(balls: Ball[]) {
  const last = balls.at(-1);
  const needed = runsNeeded(balls);
  const endedEarly = last?.score.wickets === 10 || (needed !== null && needed <= 0);
  const deliveries = balls.filter(
    (ball) => ball.innings === last?.innings && ball.over === last.over,
  );
  return {
    deliveries,
    empty: endedEarly ? 0 : BALLS_PER_OVER - (last?.ballInOver ?? 0),
    runs: deliveries.reduce((total, ball) => total + ball.runs + ball.extras, 0),
  };
}

export function highlight(ball: Ball) {
  if (ball.wicket) return 'WICKET';
  if (ball.runs === 4) return 'FOUR';
  if (ball.runs === 6) return 'SIX';
  return null;
}

export function deliveryLabel(ball: Ball) {
  if (ball.wicket) return 'W';
  switch (ball.extraType) {
    case 'wide':
      return 'Wd';
    case 'noball':
      return ball.runs ? `Nb+${ball.runs}` : 'Nb';
    case 'bye':
      return `${ball.extras}B`;
    case 'legbye':
      return `${ball.extras}Lb`;
    default:
      return String(ball.runs);
  }
}
