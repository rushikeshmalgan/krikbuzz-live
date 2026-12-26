// The rules that decide how many balls one AI commentary call covers, and which balls keep
// their place in the queue when the LLM limit can't cover them all (commentary.ts). The calls
// themselves are tested on the database in commentary.integration.test.ts.
import { describe, expect, it } from 'vitest';
import type { Ball } from '../matches/views.js';
import type { BallEvent } from '../sim/simulator.js';
import { ballFacts, batchSizeFor, coversEveryBall, fitsBall, isBigMoment } from './commentary.js';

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

describe('batchSizeFor', () => {
  it.each([
    [8, 2500, 4], // 12 a minute in all: 8 for commentary, 24 balls: 3 would do, but at least 4
    [5, 2500, 5], // the defaults (8 a minute): 5 for commentary, 4.8 needed, so 5
    [70, 2500, 4], // plenty of calls: still at least 4 balls a call
    [6, 2500, 4], // 6 calls of 4 balls: exactly the 24 balls a minute
    [2, 2500, 5], // too few for every ball: at most 5 a call
    [0, 2500, 5], // none: it never asks anyway
    [7, 3000, 4], // a ball every 3 s is 20 a minute: 20 / 7 is 3, but at least 4
  ])('%i calls a minute, a ball every %i ms: %i balls a call', (calls, intervalMs, balls) => {
    expect(batchSizeFor(calls, intervalMs)).toBe(balls);
  });
});

// The lines the batch checks let through or turn away, ball by ball. The integration tests
// cover a batch with one bad line; these cover the words a line may use.
describe('fitsBall: a line is checked against the facts of its own ball', () => {
  const TEAMS: [string, string] = ['India', 'Australia'];
  // Australia win on a single, 9 down: the template names the result.
  const winningSingle = event(
    {
      innings: 2,
      over: 5,
      ballInOver: 4,
      runs: 1,
      batter: 'D. Fairweather',
      bowler: 'T. Pillai',
      score: { runs: 151, wickets: 9, overs: '4.4', runRate: 32.36 },
      commentary: 'T. Pillai to D. Fairweather, 1 run. Australia win by 1 wicket.',
    },
    { inningsComplete: true, matchComplete: true },
  );

  function fits(line: string, ball: BallEvent): boolean {
    return fitsBall(line, ball, ballFacts(ball, TEAMS), TEAMS);
  }

  it.each([
    ['its own facts', 'D. Fairweather nudges a single and Australia are home!', winningSingle],
    [
      'a wicket word its facts use (the result, "by 1 wicket")',
      'Australia win by 1 wicket! What a finish.',
      winningSingle,
    ],
    ['a four for a four', 'FOUR! Cracking drive.', event({ runs: 4 })],
    ['a six for a six', 'That is a maximum!', event({ runs: 6 })],
    ['a wicket for a wicket', 'Caught! He has to go.', event({ wicket: true })],
  ])('lets through %s', (_name, line, ball) => {
    expect(fits(line, ball)).toBe(true);
  });

  it.each([
    ['an empty line', '', event({})],
    ['a wicket a dot did not have', 'Caught at slip!', event({})],
    ['wickets a dot did not have', 'Two wickets down now.', event({})],
    ['a four a single did not have', 'Four more to the total.', event({ runs: 1 })],
    ['a six a dot did not have', 'Six of the best!', event({})],
    ['a number its facts do not have', 'India move to 25.', event({})],
    ['a player its facts do not name', 'A. Sathe watches from the other end.', event({})],
    ['a predicted winner', 'India will win this.', event({})],
  ])('turns away %s', (_name, line, ball) => {
    expect(fits(line, ball)).toBe(false);
  });
});

describe('coversEveryBall', () => {
  it.each([
    [8, 2500, true], // 8 calls of 4 balls: 32 for 24 (6 of them are enough)
    [5, 2500, true], // the defaults: 5 calls of 5 balls, 25 for 24
    [4, 2500, false], // 4 calls of 5 balls: 20 of 24
    [0, 2500, false],
    [7, 3000, true], // 7 calls of 4 balls: 28 for 20
  ])('%i calls a minute, a ball every %i ms: %s', (calls, intervalMs, covers) => {
    expect(coversEveryBall(calls, intervalMs)).toBe(covers);
  });
});
