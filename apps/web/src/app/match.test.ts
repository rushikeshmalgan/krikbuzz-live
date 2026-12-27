import { expect, it } from 'vitest';
import {
  appendBalls,
  type Ball,
  ballNumber,
  battingSide,
  chase,
  deliveryLabel,
  deliveryWords,
  highlight,
  latestAnnouncement,
  oversNewestFirst,
  thisOver,
} from './match';

function ball(seq: number, fields: Partial<Ball> = {}): Ball {
  return {
    seq,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legal: true,
    runs: 0,
    extras: 0,
    extraType: null,
    wicket: false,
    batter: 'Batter',
    bowler: 'Bowler',
    score: { runs: 0, wickets: 0, overs: '0.1', runRate: 0 },
    commentary: 'No run.',
    commentarySource: 'template',
    ...fields,
  };
}

const first = ball(30, {
  over: 5,
  ballInOver: 6,
  score: { runs: 58, wickets: 1, overs: '5.0', runRate: 11.6 },
});
const wide = ball(51, {
  innings: 2,
  over: 4,
  ballInOver: 2,
  legal: false,
  extras: 1,
  extraType: 'wide',
  score: { runs: 41, wickets: 1, overs: '3.2', runRate: 12.3 },
});

// ballInOver counts legal balls: an extra carries the count before it, a legal ball its own.
it('labels a wide before the first legal ball with the ball it is bowled on, 3.1', () => {
  expect(ballNumber({ over: 4, ballInOver: 0, legal: false })).toBe('3.1');
  expect(ballNumber({ over: 4, ballInOver: 1, legal: true })).toBe('3.1');
});

it('labels a wide after two legal balls 3.3, the same as the legal ball that follows', () => {
  expect(ballNumber({ over: 4, ballInOver: 2, legal: false })).toBe('3.3');
  expect(ballNumber({ over: 4, ballInOver: 3, legal: true })).toBe('3.3');
});

it('labels a no-ball on the sixth ball 3.6 and never goes past 6', () => {
  expect(ballNumber({ over: 4, ballInOver: 5, legal: false })).toBe('3.6');
  expect(ballNumber({ over: 4, ballInOver: 6, legal: true })).toBe('3.6');
  expect(ballNumber({ over: 4, ballInOver: 6, legal: false })).toBe('3.6');
});

it('uses the final first-innings total plus one and counts only legal balls', () => {
  const result = chase([ball(1), first, wide]);
  expect(result).toMatchObject({ needed: 18, remaining: 10 });
  expect(result?.requiredRate).toBeCloseTo(10.8);
});

it('hides the chase without a known target or once the innings ends', () => {
  expect(chase([first])).toBeNull();
  expect(chase([wide])).toBeNull();
  expect(chase([first, { ...wide, score: { ...wide.score, runs: 59 } }])).toBeNull();
  expect(chase([first, { ...first, seq: 60, innings: 2 }])).toBeNull();
  expect(chase([first, { ...wide, score: { ...wide.score, wickets: 10 } }])).toBeNull();
});

it('counts byes as legal and includes both bat runs and extras for a no-ball', () => {
  const bye = ball(31, { innings: 2, extraType: 'bye', extras: 1 });
  const noBall = ball(32, { innings: 2, legal: false, extraType: 'noball', runs: 4, extras: 1 });
  expect(thisOver([ball(1), first, bye, noBall])).toEqual({
    deliveries: [bye, noBall],
    empty: 5,
    runs: 6,
  });
});

it('leaves six slots for an opening wide and none after the sixth legal delivery', () => {
  expect(thisOver([{ ...wide, ballInOver: 0 }]).empty).toBe(6);
  expect(thisOver([first]).empty).toBe(0);
});

it('keeps bat runs separate from extras for labels and boundary tags', () => {
  const noBall = { ...wide, extraType: 'noball' as const, runs: 4 };
  const legBye = ball(1, { extraType: 'legbye', extras: 4 });
  expect(deliveryLabel(wide)).toBe('Wd');
  expect(deliveryLabel(noBall)).toBe('Nb+4');
  expect(highlight(noBall)).toBe('FOUR');
  expect(deliveryLabel(legBye)).toBe('4Lb');
  expect(highlight(legBye)).toBeNull();
  expect(thisOver([legBye])).toMatchObject({ empty: 5, runs: 4 });
});

it('shows no remaining slots after a winning wide or a tenth wicket mid-over', () => {
  const winner = { ...wide, score: { ...wide.score, runs: 59 } };
  expect(thisOver([first, winner]).empty).toBe(0);
  const out = ball(15, {
    over: 3,
    ballInOver: 3,
    wicket: true,
    score: { runs: 18, wickets: 10, overs: '2.3', runRate: 7.2 },
  });
  expect(thisOver([out]).empty).toBe(0);
});

it('ignores stale and duplicate deliveries in overlapping replay and live batches', () => {
  const next = ball(31, { innings: 2 });
  expect(appendBalls([first], [ball(1), first, next, next])).toEqual([first, next]);
});

it('discards the previous cycle on reset and on a natural rollover', () => {
  const reset = ball(31, { cycle: 2 });
  expect(appendBalls([], [first, reset])).toEqual([reset]);
  const next = ball(52, { cycle: 2 });
  expect(appendBalls([first, wide], [next])).toEqual([next]);
});

const teams = { teamA: 'India', teamB: 'Australia' };

it('announces a wicket and the end of each over, with the score in words; not an ordinary ball', () => {
  const dot = ball(10, {
    over: 3,
    ballInOver: 3,
    score: { runs: 27, wickets: 1, overs: '2.3', runRate: 10.8 },
  });
  const out = ball(11, {
    over: 3,
    ballInOver: 4,
    wicket: true,
    score: { runs: 27, wickets: 2, overs: '2.4', runRate: 10.13 },
  });
  const overEnd = ball(12, {
    over: 3,
    ballInOver: 6,
    score: { runs: 31, wickets: 2, overs: '3.0', runRate: 10.33 },
  });
  const lastBallOut = ball(12, {
    over: 3,
    ballInOver: 6,
    wicket: true,
    score: { runs: 31, wickets: 3, overs: '3.0', runRate: 10.33 },
  });

  expect(latestAnnouncement([dot], teams, 0)).toBe('');
  expect(latestAnnouncement([dot, out], teams, 0)).toBe('Wicket. India 27 for 2 after 2.4 overs.');
  expect(latestAnnouncement([overEnd], teams, 0)).toBe('End of over 3. India 31 for 2.');
  expect(latestAnnouncement([lastBallOut], teams, 0)).toBe(
    'Wicket. End of over 3. India 31 for 3.',
  );
});

it('a wide or no-ball never ends the over: ballInOver counts legal balls', () => {
  const wideAfterFive = ball(20, {
    over: 2,
    ballInOver: 5,
    legal: false,
    extras: 1,
    extraType: 'wide',
    score: { runs: 9, wickets: 0, overs: '1.5', runRate: 7.71 },
  });
  expect(latestAnnouncement([wideAfterFive], teams, 0)).toBe('');
});

it('announces all out and a won chase', () => {
  const allOut = ball(40, {
    innings: 1,
    over: 4,
    ballInOver: 3,
    wicket: true,
    score: { runs: 98, wickets: 10, overs: '3.3', runRate: 28 },
  });
  const won = ball(70, {
    innings: 2,
    over: 5,
    ballInOver: 2,
    runs: 4,
    score: { runs: 99, wickets: 3, overs: '4.2', runRate: 22.85 },
  });

  expect(latestAnnouncement([allOut], teams, 0)).toBe('Wicket. India all out for 98.');
  expect(latestAnnouncement([allOut, won], teams, 0)).toBe(
    'Australia 99 for 3 after 4.2 overs. Australia win.',
  );
});

it('says only the newest announcement after the given seq: a burst of balls is read out once', () => {
  const overOne = ball(6, {
    over: 1,
    ballInOver: 6,
    score: { runs: 8, wickets: 0, overs: '1.0', runRate: 8 },
  });
  const out = ball(9, {
    over: 2,
    ballInOver: 3,
    wicket: true,
    score: { runs: 10, wickets: 1, overs: '1.3', runRate: 6.67 },
  });
  const dot = ball(10, {
    over: 2,
    ballInOver: 4,
    score: { runs: 10, wickets: 1, overs: '1.4', runRate: 6 },
  });

  expect(latestAnnouncement([overOne, out, dot], teams, 0)).toBe(
    'Wicket. India 10 for 1 after 1.3 overs.',
  );
  // Balls at or before the seq the panel opened at are never read out.
  expect(latestAnnouncement([overOne, out, dot], teams, 9)).toBe('');
  expect(latestAnnouncement([overOne, dot], teams, 6)).toBe('');
});

it('puts each delivery of the over strip into words for screen readers', () => {
  const cases: [Partial<Ball>, string][] = [
    [{ wicket: true }, 'wicket'],
    [{ legal: false, extras: 1, extraType: 'wide' }, 'wide'],
    [{ legal: false, extras: 3, extraType: 'wide' }, 'wide, 3 runs'],
    [{ legal: false, extras: 1, extraType: 'noball' }, 'no ball'],
    [{ legal: false, runs: 4, extras: 1, extraType: 'noball' }, 'no ball, plus 4'],
    [{ extras: 1, extraType: 'bye' }, '1 bye'],
    [{ extras: 2, extraType: 'bye' }, '2 byes'],
    [{ extras: 1, extraType: 'legbye' }, '1 leg bye'],
    [{ extras: 3, extraType: 'legbye' }, '3 leg byes'],
    [{ runs: 0 }, 'no run'],
    [{ runs: 1 }, '1 run'],
    [{ runs: 4 }, '4 runs'],
  ];
  for (const [fields, words] of cases) {
    expect(deliveryWords(ball(1, fields))).toBe(words);
  }
});

it('groups the commentary by over: newest over first, newest ball first, with runs and wickets', () => {
  const one = ball(1, { over: 1, ballInOver: 1, runs: 1 });
  const four = ball(2, { over: 1, ballInOver: 2, runs: 4 });
  const out = ball(3, { over: 2, ballInOver: 1, wicket: true });
  const wide = ball(4, { over: 2, ballInOver: 1, legal: false, extraType: 'wide', extras: 1 });
  const six = ball(5, { innings: 2, over: 1, ballInOver: 1, runs: 6 });

  expect(oversNewestFirst([one, four, out, wide, six])).toEqual([
    { key: 5, innings: 2, over: 1, balls: [six], runs: 6, wickets: 0 },
    { key: 3, innings: 1, over: 2, balls: [wide, out], runs: 1, wickets: 1 },
    { key: 1, innings: 1, over: 1, balls: [four, one], runs: 5, wickets: 0 },
  ]);
});

it('keeps the same over number of the two innings apart, and has no overs before the first ball', () => {
  expect(oversNewestFirst([])).toEqual([]);
  const groups = oversNewestFirst([ball(1, { over: 3 }), ball(2, { innings: 2, over: 3 })]);
  expect(groups.map((group) => [group.innings, group.over])).toEqual([
    [2, 3],
    [1, 3],
  ]);
});

it('names the side batting: team A in innings 1, team B in innings 2', () => {
  const match = { teamA: 'India', teamB: 'Australia' };
  expect(battingSide(match, 1)).toBe('India');
  expect(battingSide(match, 2)).toBe('Australia');
});
