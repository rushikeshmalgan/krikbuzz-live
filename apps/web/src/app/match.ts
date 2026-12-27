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

// The commentary's overs (27 Dec), newest first, each with its balls newest first, so the list
// can keep the latest overs open and fold the rest. An over is a run of balls with the same
// innings and over number; the feed keeps only the current game, so a run never mixes games.
export type OverGroup = {
  // The over's first ball: unique, and the same while the over fills up.
  key: number;
  innings: 1 | 2;
  over: number;
  balls: Ball[];
  runs: number;
  wickets: number;
};

export function oversNewestFirst(balls: Ball[]): OverGroup[] {
  const groups: OverGroup[] = [];
  for (const ball of balls) {
    const group = groups.at(-1);
    if (group && group.innings === ball.innings && group.over === ball.over) {
      group.balls.push(ball);
      group.runs += ball.runs + ball.extras;
      group.wickets += ball.wicket ? 1 : 0;
    } else {
      groups.push({
        key: ball.seq,
        innings: ball.innings,
        over: ball.over,
        balls: [ball],
        runs: ball.runs + ball.extras,
        wickets: ball.wicket ? 1 : 0,
      });
    }
  }
  return groups.reverse().map((group) => ({ ...group, balls: group.balls.toReversed() }));
}

// The side batting in an innings: team A bats first.
export function battingSide(match: Pick<Match, 'teamA' | 'teamB'>, innings: 1 | 2) {
  return innings === 1 ? match.teamA : match.teamB;
}

export function highlight(ball: Ball) {
  if (ball.wicket) return 'WICKET';
  if (ball.runs === 4) return 'FOUR';
  if (ball.runs === 6) return 'SIX';
  return null;
}

// The ball a delivery is bowled on, as a scorer writes it: "3.1" is the first ball of the fourth
// over. ballInOver counts legal balls, this one included only if it is legal, so a wide or a
// no-ball is bowled on the next legal ball's number: the legal count + 1, at most 6. A wide before
// the first legal ball is "3.1", not "3.0".
export function ballNumber(ball: Pick<Ball, 'over' | 'ballInOver' | 'legal'>) {
  const legalBefore = ball.legal ? ball.ballInOver - 1 : ball.ballInOver;
  return `${ball.over - 1}.${Math.min(legalBefore + 1, BALLS_PER_OVER)}`;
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

// The over strip's labels in words, for screen readers: "W" or "Nb+4" alone says little.
export function deliveryWords(ball: Ball) {
  if (ball.wicket) return 'wicket';
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  switch (ball.extraType) {
    case 'wide':
      return ball.extras > 1 ? `wide, ${ball.extras} runs` : 'wide';
    case 'noball':
      return ball.runs ? `no ball, plus ${ball.runs}` : 'no ball';
    case 'bye':
      return count(ball.extras, 'bye');
    case 'legbye':
      return count(ball.extras, 'leg bye');
    default:
      return ball.runs === 0 ? 'no run' : count(ball.runs, 'run');
  }
}

// What a screen reader hears after this ball, or null for an ordinary one: a wicket, the end of
// an over, all out or a won chase, with the score in words ("27 for 2", not "27/2"). A ball
// comes every 2.5 s: reading every score out would drown everything else on the page.
function announcement(ball: Ball, team: string, needed: number | null): string | null {
  // ballInOver counts legal balls, so only a legal ball can be the over's sixth.
  const overEnd = ball.legal && ball.ballInOver === BALLS_PER_OVER;
  const won = needed !== null && needed <= 0;
  if (!ball.wicket && !overEnd && !won) return null;
  const { runs, wickets, overs } = ball.score;
  const parts: string[] = [];
  if (ball.wicket) parts.push('Wicket.');
  if (overEnd) parts.push(`End of over ${ball.over}.`);
  parts.push(
    wickets === 10
      ? `${team} all out for ${runs}.`
      : `${team} ${runs} for ${wickets}${overEnd ? '' : ` after ${overs} overs`}.`,
  );
  if (won) parts.push(`${team} win.`);
  return parts.join(' ');
}

// The newest announcement among the balls after `afterSeq` (the last ball when the Live panel
// opened), or '' when none of them has one. One live region holds it, so a burst of balls (a
// replay after a reconnect) is read out once, and nothing from before the fan arrived.
export function latestAnnouncement(
  balls: Ball[],
  { teamA, teamB }: Pick<Match, 'teamA' | 'teamB'>,
  afterSeq: number,
) {
  for (let i = balls.length - 1; i >= 0; i -= 1) {
    const ball = balls[i];
    if (!ball || ball.seq <= afterSeq) break;
    // The chase is won once the runs needed reach 0: count them up to this ball.
    const needed = ball.innings === 2 ? runsNeeded(balls.slice(0, i + 1)) : null;
    const text = announcement(ball, ball.innings === 1 ? teamA : teamB, needed);
    if (text) return text;
  }
  return '';
}
