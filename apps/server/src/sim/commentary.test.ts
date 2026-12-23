import { describe, expect, it } from 'vitest';
import { templateCommentary } from './commentary.js';
import { bowl, initialState, type MatchSetup, type Outcome, type SimState } from './engine.js';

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
const times = (n: number, outcome: Outcome): Outcome[] => Array<Outcome>(n).fill(outcome);

// Bowls the outcomes and returns the commentary line of the last one.
function lastLine(outcomes: Outcome[], start: SimState = initialState()): string {
  let state = start;
  let line = '';
  for (const outcome of outcomes) {
    const result = bowl(state, outcome, setup);
    line = templateCommentary(state, result, setup);
    state = result.next;
  }
  return line;
}

// The state at the start of innings 2, after India made `runs` in 5 overs.
function chaseOf(runs: number): SimState {
  return { ...initialState(), innings: 2, firstInningsRuns: runs };
}

describe('templateCommentary: one line per delivery, "<bowler> to <batter>, <what happened>"', () => {
  it.each<[string, Outcome, string]>([
    ['a dot ball', dot, 'AB1 to I1, no run.'],
    ['a single', { kind: 'runs', runs: 1 }, 'AB1 to I1, 1 run.'],
    ['two runs', { kind: 'runs', runs: 2 }, 'AB1 to I1, 2 runs.'],
    ['three runs', { kind: 'runs', runs: 3 }, 'AB1 to I1, 3 runs.'],
    ['a four', { kind: 'runs', runs: 4 }, 'AB1 to I1, FOUR!'],
    ['a six', { kind: 'runs', runs: 6 }, 'AB1 to I1, SIX!'],
    ['a wicket', { kind: 'wicket' }, 'AB1 to I1, OUT!'],
    ['a wide', { kind: 'wide' }, 'AB1 to I1, wide.'],
    ['a no-ball', { kind: 'noball', runs: 0 }, 'AB1 to I1, no-ball.'],
    [
      'a no-ball hit for one',
      { kind: 'noball', runs: 1 },
      'AB1 to I1, no-ball, 1 run off the bat.',
    ],
    [
      'a no-ball hit for four',
      { kind: 'noball', runs: 4 },
      'AB1 to I1, no-ball, FOUR off the bat.',
    ],
    ['one bye', { kind: 'bye', runs: 1 }, 'AB1 to I1, 1 bye.'],
    ['four byes', { kind: 'bye', runs: 4 }, 'AB1 to I1, 4 byes.'],
    ['one leg-bye', { kind: 'legbye', runs: 1 }, 'AB1 to I1, 1 leg-bye.'],
    ['two leg-byes', { kind: 'legbye', runs: 2 }, 'AB1 to I1, 2 leg-byes.'],
  ])('%s', (_label, outcome, expected) => {
    expect(lastLine([outcome])).toBe(expected);
  });

  it('names the batter on strike and the bowler of the over', () => {
    // After a single the batters have swapped; over 2 has the next bowler.
    expect(lastLine([{ kind: 'runs', runs: 1 }, dot])).toBe('AB1 to I2, no run.');
    expect(lastLine(times(7, dot))).toBe('AB2 to I2, no run.');
  });
});

describe('templateCommentary: the end of an innings and of the match', () => {
  it('innings 1 ends after 5 overs: the score and the target', () => {
    expect(lastLine([...times(29, dot), { kind: 'runs', runs: 4 }])).toBe(
      'AB5 to I1, FOUR! End of innings: India 4/0 (5.0 overs). Australia need 5 to win.',
    );
  });

  it('innings 1 ends all out, part-way through an over', () => {
    expect(lastLine([dot, ...times(10, { kind: 'wicket' })])).toBe(
      'AB2 to I11, OUT! End of innings: India all out for 0 (1.5 overs). Australia need 1 to win.',
    );
  });

  it('the chasing side passes the target: they win by the wickets they have left', () => {
    expect(lastLine([{ kind: 'runs', runs: 6 }], chaseOf(5))).toBe(
      'IB1 to A1, SIX! Australia win by 10 wickets.',
    );
  });

  it('one wicket left is "1 wicket"', () => {
    const nineDown: SimState = { ...chaseOf(5), wickets: 9, striker: 10, nextBatter: 11 };
    expect(lastLine([{ kind: 'runs', runs: 6 }], nineDown)).toBe(
      'IB1 to A11, SIX! Australia win by 1 wicket.',
    );
  });

  it('a wide can win the match', () => {
    const level: SimState = { ...chaseOf(5), runs: 5 };
    expect(lastLine([{ kind: 'wide' }], level)).toBe(
      'IB1 to A1, wide. Australia win by 10 wickets.',
    );
  });

  it('the chase falls short: the side batting first wins by the runs it was ahead', () => {
    expect(lastLine(times(30, dot), chaseOf(7))).toBe('IB5 to A1, no run. India win by 7 runs.');
    expect(lastLine(times(30, dot), chaseOf(1))).toBe('IB5 to A1, no run. India win by 1 run.');
  });

  it('a level score at the end is a tie', () => {
    const level: SimState = { ...chaseOf(4), runs: 4 };
    expect(lastLine(times(30, dot), level)).toBe('IB5 to A1, no run. Match tied.');
  });

  it('a chasing side bowled out short of the target loses by runs', () => {
    const nineDown: SimState = {
      ...chaseOf(20),
      runs: 12,
      wickets: 9,
      striker: 10,
      nextBatter: 11,
    };
    expect(lastLine([{ kind: 'wicket' }], nineDown)).toBe('IB1 to A11, OUT! India win by 8 runs.');
  });
});
