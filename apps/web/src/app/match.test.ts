import { expect, it } from 'vitest';
import { appendBalls, type Ball, chase, thisOver } from './match';

function ball(seq: number, fields: Partial<Ball> = {}): Ball {
  return {
    seq,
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

it('ignores stale and duplicate deliveries in overlapping replay and live batches', () => {
  const next = ball(31, { innings: 2 });
  expect(appendBalls([first], [ball(1), first, next, next])).toEqual([first, next]);
});

it('discards the previous cycle on a reset or when the innings roll back to one', () => {
  const reset = ball(31, { cycle: 2 });
  expect(appendBalls([], [{ ...first, cycle: 1 }, reset])).toEqual([reset]);
  const next = ball(52);
  expect(appendBalls([first, wide], [next])).toEqual([next]);
});
