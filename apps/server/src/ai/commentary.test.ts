// The two rules that decide which balls AI commentary asks about when its share of the LLM
// limit can't cover them all (commentary.ts). The calls themselves are tested on the database
// in commentary.integration.test.ts.
import { describe, expect, it } from 'vitest';
import type { Ball } from '../matches/views.js';
import type { BallEvent } from '../sim/simulator.js';
import { coversEveryBall, isBigMoment } from './commentary.js';

// A legal dot ball, mid-over, with every field a stored ball has.
const DOT: Ball = {
  seq: 40,
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  over: 3,
  ballInOver: 2,
  legal: true,
  runs: 0,
  extras: 0,
  extraType: null,
  wicket: false,
  batter: 'K. Dhanraj',
  bowler: 'A. Thornbury',
  score: { runs: 21, wickets: 1, overs: '2.2', runRate: 9 },
  commentary: 'A. Thornbury to K. Dhanraj, no run.',
  commentarySource: 'template',
  createdAt: '2026-12-25T10:00:00.000Z',
};

function event(ball: Partial<Ball>, ends: Partial<BallEvent> = {}): BallEvent {
  return {
    ball: { ...DOT, ...ball },
    overComplete: false,
    inningsComplete: false,
    matchComplete: false,
    overScored: null,
    breakAfter: null,
    resumed: false,
    ...ends,
  };
}

describe('isBigMoment', () => {
  it.each([
    ['a wicket', event({ wicket: true })],
    ['a four off the bat', event({ runs: 4 })],
    ['a six off the bat', event({ runs: 6 })],
    ['a four off a no-ball', event({ legal: false, runs: 4, extras: 1, extraType: 'noball' })],
    ["an over's last ball, even a dot", event({}, { overComplete: true })],
    [
      'the ball that ends an innings',
      event({ wicket: false }, { overComplete: true, inningsComplete: true }),
    ],
    [
      'the ball that ends the match',
      event({ runs: 1 }, { overComplete: true, inningsComplete: true, matchComplete: true }),
    ],
  ])('%s is one', (_name, ball) => {
    expect(isBigMoment(ball)).toBe(true);
  });

  it.each([
    ['a dot mid-over', event({})],
    ['a single', event({ runs: 1 })],
    ['three runs', event({ runs: 3 })],
    ['four byes (not off the bat)', event({ runs: 0, extras: 4, extraType: 'bye' })],
    ['a wide', event({ legal: false, extras: 1, extraType: 'wide' })],
  ])('%s is not', (_name, ball) => {
    expect(isBigMoment(ball)).toBe(false);
  });
});

describe('coversEveryBall', () => {
  it.each([
    [24, 2500, true], // exactly one call per ball
    [23, 2500, false],
    [5, 2500, false], // the defaults: 70% of 8 a minute, a ball every 2.5 s
    [20, 3000, true], // a ball every 3 s is 20 a minute
  ])('%i calls a minute, a ball every %i ms: %s', (calls, intervalMs, covers) => {
    expect(coversEveryBall(calls, intervalMs)).toBe(covers);
  });
});
