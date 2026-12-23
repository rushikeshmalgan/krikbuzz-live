import { describe, expect, it } from 'vitest';
import {
  bowl,
  initialState,
  OUTCOME_TABLE,
  parseState,
  pickOutcome,
  type BowlResult,
  type MatchSetup,
  type Outcome,
  type SimState,
} from './engine.js';
import { legalBallsInInnings } from './score.js';

const names = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

const setup: MatchSetup = {
  oversPerInnings: 5,
  teams: [
    { name: 'India', batters: names('I', 11), bowlers: names('IB', 5) },
    { name: 'Australia', batters: names('A', 11), bowlers: names('AB', 5) },
  ],
};

const dot: Outcome = { kind: 'runs', runs: 0 };
const runs = (n: 1 | 2 | 3 | 4 | 6): Outcome => ({ kind: 'runs', runs: n });
const wicket: Outcome = { kind: 'wicket' };
const wide: Outcome = { kind: 'wide' };
const noball = (bat: 0 | 1 | 2 | 4 | 6): Outcome => ({ kind: 'noball', runs: bat });
const bye = (n: 1 | 2 | 4): Outcome => ({ kind: 'bye', runs: n });
const legbye = (n: 1 | 2 | 4): Outcome => ({ kind: 'legbye', runs: n });

// Bowls the outcomes in order and returns every result plus the final state.
function play(
  outcomes: Outcome[],
  start: SimState = initialState(),
): { results: BowlResult[]; state: SimState } {
  const results: BowlResult[] = [];
  let state = start;
  for (const outcome of outcomes) {
    const result = bowl(state, outcome, setup);
    results.push(result);
    state = result.next;
  }
  return { results, state };
}

const times = (n: number, outcome: Outcome): Outcome[] => Array<Outcome>(n).fill(outcome);
const last = (results: BowlResult[]): BowlResult => {
  const result = results.at(-1);
  if (result === undefined) throw new Error('no results');
  return result;
};

describe('initialState and parseState', () => {
  it('starts innings 1, over 1, at 0/0 with the openers in and no first-innings total', () => {
    expect(initialState()).toEqual({
      innings: 1,
      over: 1,
      legalBallsInOver: 0,
      deliveriesInOver: 0,
      runs: 0,
      wickets: 0,
      striker: 0,
      nonStriker: 1,
      nextBatter: 2,
      firstInningsRuns: null,
    });
  });

  it("reads '{}' (a new cycle, as the seed and reset store it) as the initial state", () => {
    expect(parseState({})).toEqual(initialState());
  });

  it('reads back a state saved after some balls', () => {
    const { state } = play([runs(4), wide, wicket]);
    expect(parseState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('refuses a state that is neither {} nor a valid saved state', () => {
    expect(() => parseState({ innings: 3 })).toThrow('Invalid simulator state');
    expect(() => parseState(null)).toThrow('Invalid simulator state');
  });
});

describe('a legal delivery', () => {
  it('is ball 1 of over 1; the score after it is correct to the ball', () => {
    const { results, state } = play([runs(4)]);
    const { ball } = last(results);

    expect(ball).toEqual({
      innings: 1,
      over: 1,
      ballInOver: 1,
      legal: true,
      runs: 4,
      extras: 0,
      extraType: null,
      wicket: false,
      batter: 'I1',
      bowler: 'AB1',
      scoreRuns: 4,
      scoreWickets: 0,
    });
    expect(state).toMatchObject({ legalBallsInOver: 1, deliveriesInOver: 1, runs: 4 });
  });
});

describe('wides and no-balls (not legal: they do not count towards the over)', () => {
  it('a wide adds 1 extra and keeps ballInOver at the legal balls already bowled (0 here)', () => {
    const { results, state } = play([wide]);

    expect(last(results).ball).toMatchObject({
      over: 1,
      ballInOver: 0,
      legal: false,
      runs: 0,
      extras: 1,
      extraType: 'wide',
      scoreRuns: 1,
    });
    // deliveriesInOver counts it, so the T-009 lock sees the over has started.
    expect(state).toMatchObject({ legalBallsInOver: 0, deliveriesInOver: 1, runs: 1 });
  });

  it('a no-ball adds 1 extra plus the runs off the bat', () => {
    const { results } = play([dot, dot, noball(4)]);

    expect(last(results).ball).toMatchObject({
      ballInOver: 2,
      legal: false,
      runs: 4,
      extras: 1,
      extraType: 'noball',
      scoreRuns: 5,
    });
  });

  it('an over with two wides and a no-ball needs 9 deliveries; the over ends on the 6th legal one', () => {
    const outcomes = [dot, wide, dot, noball(0), dot, wide, dot, dot, dot];
    const { results, state } = play(outcomes);

    expect(results.map((r) => r.overComplete)).toEqual([...Array<boolean>(8).fill(false), true]);
    expect(results.map((r) => r.ball.ballInOver)).toEqual([1, 1, 2, 2, 3, 3, 4, 5, 6]);
    expect(results.every((r) => r.ball.over === 1)).toBe(true);
    expect(state).toMatchObject({ over: 2, legalBallsInOver: 0, deliveriesInOver: 0, runs: 3 });
  });
});

describe('byes and leg-byes', () => {
  it('are legal balls whose runs are extras, not runs off the bat', () => {
    const { results } = play([bye(2), legbye(4)]);

    expect(results[0]?.ball).toMatchObject({
      legal: true,
      ballInOver: 1,
      runs: 0,
      extras: 2,
      extraType: 'bye',
      scoreRuns: 2,
    });
    expect(results[1]?.ball).toMatchObject({
      legal: true,
      ballInOver: 2,
      extras: 4,
      extraType: 'legbye',
      scoreRuns: 6,
    });
  });
});

describe('strike rotation', () => {
  it('odd runs swap the batters; even runs do not', () => {
    const { results } = play([runs(1), runs(2), runs(3), dot]);

    expect(results.map((r) => r.ball.batter)).toEqual(['I1', 'I2', 'I2', 'I1']);
  });

  it('odd byes and odd runs off a no-ball swap too; a wide does not', () => {
    const { results } = play([bye(1), noball(1), wide, dot]);

    expect(results.map((r) => r.ball.batter)).toEqual(['I1', 'I2', 'I1', 'I1']);
  });

  it('the batters swap ends at the end of an over', () => {
    const { results } = play([...times(6, dot), dot]);

    expect(results[5]?.ball.batter).toBe('I1');
    expect(results[6]?.ball.batter).toBe('I2');
  });
});

describe('wickets', () => {
  it('add a wicket and bring the next batter in on strike', () => {
    const { results, state } = play([runs(4), wicket, dot]);

    expect(results[1]?.ball).toMatchObject({
      legal: true,
      wicket: true,
      runs: 0,
      batter: 'I1',
      scoreRuns: 4,
      scoreWickets: 1,
    });
    expect(results[2]?.ball.batter).toBe('I3');
    expect(state).toMatchObject({ wickets: 1, striker: 2, nonStriker: 1, nextBatter: 3 });
  });
});

describe('bowlers', () => {
  it('the fielding side changes bowler every over', () => {
    const { results } = play([...times(6, dot), dot]);

    expect(results[0]?.ball.bowler).toBe('AB1');
    expect(results[6]?.ball.bowler).toBe('AB2');
  });
});

describe('end of an innings', () => {
  it('after 5 overs: the last ball completes the over and the innings; innings 2 starts at 0/0', () => {
    const { results, state } = play([...times(29, dot), runs(4)]);
    const final = last(results);

    expect(final.ball).toMatchObject({ innings: 1, over: 5, ballInOver: 6, scoreRuns: 4 });
    expect(final).toMatchObject({
      overComplete: true,
      inningsComplete: true,
      matchComplete: false,
    });
    expect(state).toEqual({
      ...initialState(),
      innings: 2,
      firstInningsRuns: 4,
    });
  });

  it('at 10 wickets, mid-over: the partial over counts as complete', () => {
    const { results, state } = play([dot, ...times(10, wicket)]);
    const final = last(results);

    // 11 legal balls: over 2, ball 5.
    expect(final.ball).toMatchObject({ over: 2, ballInOver: 5, scoreWickets: 10 });
    expect(final).toMatchObject({
      overComplete: true,
      inningsComplete: true,
      matchComplete: false,
    });
    expect(state).toMatchObject({ innings: 2, over: 1, runs: 0, wickets: 0, firstInningsRuns: 0 });
  });

  it('innings 2: Australia bats and India bowls', () => {
    const { state } = play([...times(30, dot)]);
    const { results } = play([dot], state);

    expect(last(results).ball).toMatchObject({ innings: 2, batter: 'A1', bowler: 'IB1' });
  });
});

describe('end of the match (the cycle)', () => {
  // Innings 1: 30 balls for 6 runs (one six, then dots).
  const afterFirstInnings = play([runs(6), ...times(29, dot)]).state;

  it('ends as soon as the chasing side passes the target, mid-over; the next state is a new cycle', () => {
    const { results, state } = play([runs(4), runs(3)], afterFirstInnings);
    const final = last(results);

    expect(final.ball).toMatchObject({ innings: 2, over: 1, ballInOver: 2, scoreRuns: 7 });
    expect(final).toMatchObject({ overComplete: true, inningsComplete: true, matchComplete: true });
    expect(state).toEqual(initialState());
  });

  it('a level score is not past the target: the chase goes on', () => {
    const { results } = play([runs(6)], afterFirstInnings);

    expect(last(results)).toMatchObject({ inningsComplete: false, matchComplete: false });
  });

  it('ends when innings 2 runs out of overs short of the target', () => {
    const { results, state } = play(times(30, dot), afterFirstInnings);

    expect(last(results)).toMatchObject({ inningsComplete: true, matchComplete: true });
    expect(state).toEqual(initialState());
  });
});

describe('scoreboard invariants over many random balls (seeded, so repeatable)', () => {
  // mulberry32: a tiny seeded pseudo-random generator (test only).
  function seeded(seed: number): () => number {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('score, overs and wickets stay consistent ball by ball for 5,000 deliveries', () => {
    const random = seeded(42);
    let state = initialState();
    let matches = 0;
    let runsThisInnings = 0;
    let legalThisInnings = 0;
    const kinds = new Set<string>();

    for (let i = 0; i < 5000; i += 1) {
      const outcome = pickOutcome(random);
      kinds.add(outcome.kind);
      const result = bowl(state, outcome, setup);
      const { ball } = result;

      runsThisInnings += ball.runs + ball.extras;
      legalThisInnings += ball.legal ? 1 : 0;
      expect(ball.scoreRuns).toBe(runsThisInnings);
      expect(legalBallsInInnings(ball.over, ball.ballInOver)).toBe(legalThisInnings);
      expect(ball.over).toBeGreaterThanOrEqual(1);
      expect(ball.over).toBeLessThanOrEqual(setup.oversPerInnings);
      expect(ball.ballInOver).toBeLessThanOrEqual(6);
      expect(ball.scoreWickets).toBeLessThanOrEqual(10);
      expect(legalThisInnings).toBeLessThanOrEqual(setup.oversPerInnings * 6);

      if (result.inningsComplete) {
        runsThisInnings = 0;
        legalThisInnings = 0;
      }
      if (result.matchComplete) {
        matches += 1;
      }
      state = result.next;
    }

    expect(matches).toBeGreaterThan(30);
    expect([...kinds].sort()).toEqual(['bye', 'legbye', 'noball', 'runs', 'wicket', 'wide']);
  });
});

describe('pickOutcome', () => {
  it('maps the random number onto the weighted table: 0 picks the first entry, just under 1 the last', () => {
    expect(pickOutcome(() => 0)).toEqual(OUTCOME_TABLE[0]?.outcome);
    expect(pickOutcome(() => 0.999999)).toEqual(OUTCOME_TABLE.at(-1)?.outcome);
  });

  it('includes wides, no-balls and wickets', () => {
    const kinds = OUTCOME_TABLE.map((entry) => entry.outcome.kind);
    expect(kinds).toEqual(expect.arrayContaining(['wide', 'noball', 'wicket']));
  });
});
