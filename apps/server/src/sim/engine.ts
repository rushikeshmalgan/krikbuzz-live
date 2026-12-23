// The match simulator's rules (pure: no database, no clock, no randomness of its own).
// bowl() takes the current state and what happened on the delivery, and returns the
// ball to store plus the next state. The caller picks the outcome, so tests can script
// wides, no-balls and wickets exactly, and the live loop picks them at random.
import { z } from 'zod';
import { legalBallsInInnings } from './score.js';

// What happened on one delivery.
// - runs: legal ball, runs off the bat (0 is a dot ball).
// - wicket: legal ball, the striker is out, no runs.
// - wide: not legal, 1 extra.
// - noball: not legal, 1 extra plus any runs off the bat.
// - bye / legbye: legal ball, the runs are extras (not off the bat).
export type Outcome =
  | { kind: 'runs'; runs: 0 | 1 | 2 | 3 | 4 | 6 }
  | { kind: 'wicket' }
  | { kind: 'wide' }
  | { kind: 'noball'; runs: 0 | 1 | 2 | 4 | 6 }
  | { kind: 'bye' | 'legbye'; runs: 1 | 2 | 4 };

export interface TeamSheet {
  name: string;
  batters: string[]; // batting order, 11 names
  bowlers: string[]; // bowl in turn, one over each
}

export interface MatchSetup {
  oversPerInnings: number;
  // teams[0] bats in innings 1, teams[1] in innings 2.
  teams: [TeamSheet, TeamSheet];
}

// Saved in matches.state after every ball. Describes the NEXT delivery's situation.
// innings, over and deliveriesInOver are also what the T-009 prediction lock reads:
// deliveriesInOver > 0 means the over has started (a wide or no-ball counts).
export interface SimState {
  innings: 1 | 2;
  over: number; // 1-based
  legalBallsInOver: number; // 0-5
  deliveriesInOver: number; // legal and illegal
  runs: number; // batting side's score in this innings
  wickets: number;
  striker: number; // index into the batting side's batters
  nonStriker: number;
  nextBatter: number;
  firstInningsRuns: number | null; // set when innings 1 ends; the target is this + 1
}

// The facts of one delivery, as stored in the balls table (seq and cycle are added
// by the simulator, which owns the database side).
export interface BallFacts {
  innings: 1 | 2;
  over: number;
  ballInOver: number; // legal balls in the over after this one; a wide/no-ball keeps the count before it
  legal: boolean;
  runs: number; // off the bat
  extras: number;
  extraType: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  wicket: boolean;
  batter: string;
  bowler: string;
  scoreRuns: number; // after this delivery
  scoreWickets: number;
}

export interface BowlResult {
  ball: BallFacts;
  next: SimState;
  // The over is finished: its 6th legal ball, or the innings ended part-way through it.
  // T-010 scores the over's predictions in the same transaction when this is true.
  overComplete: boolean;
  inningsComplete: boolean;
  // Innings 2 is over: the cycle ends and `next` is a fresh state for the new cycle.
  matchComplete: boolean;
}

const ALL_OUT = 10;

export function initialState(): SimState {
  return {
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
  };
}

const count = z.number().int().min(0);
const stateSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1),
  legalBallsInOver: count.max(5),
  deliveriesInOver: count,
  runs: count,
  wickets: count.max(ALL_OUT - 1),
  striker: count,
  nonStriker: count,
  nextBatter: count,
  firstInningsRuns: count.nullable(),
});

// Reads matches.state. '{}' is how the seed and /simulate reset store "start a new cycle".
// Anything else must be a complete saved state: a damaged one is an error, never a
// silent restart (which would quietly change the score fans are watching).
export function parseState(json: unknown): SimState {
  if (typeof json === 'object' && json !== null && Object.keys(json).length === 0) {
    return initialState();
  }
  const result = stateSchema.safeParse(json);
  if (!result.success) {
    throw new Error('Invalid simulator state in matches.state');
  }
  return result.data;
}

// What the delivery adds: runs off the bat, extras, whether it is a legal ball,
// and how many runs the batters actually ran (odd = they swap ends).
function deliveryFacts(outcome: Outcome): {
  runs: number;
  extras: number;
  extraType: BallFacts['extraType'];
  legal: boolean;
  wicket: boolean;
  ranRuns: number;
} {
  switch (outcome.kind) {
    case 'runs':
      return {
        runs: outcome.runs,
        extras: 0,
        extraType: null,
        legal: true,
        wicket: false,
        ranRuns: outcome.runs,
      };
    case 'wicket':
      return { runs: 0, extras: 0, extraType: null, legal: true, wicket: true, ranRuns: 0 };
    case 'wide':
      return { runs: 0, extras: 1, extraType: 'wide', legal: false, wicket: false, ranRuns: 0 };
    case 'noball':
      return {
        runs: outcome.runs,
        extras: 1,
        extraType: 'noball',
        legal: false,
        wicket: false,
        ranRuns: outcome.runs,
      };
    case 'bye':
    case 'legbye':
      return {
        runs: 0,
        extras: outcome.runs,
        extraType: outcome.kind,
        legal: true,
        wicket: false,
        ranRuns: outcome.runs,
      };
  }
}

function nameAt(list: string[], index: number): string {
  const name = list[index % list.length];
  if (name === undefined) {
    throw new Error('A team sheet has no players');
  }
  return name;
}

export function bowl(state: SimState, outcome: Outcome, setup: MatchSetup): BowlResult {
  const batting = setup.teams[state.innings - 1];
  const fielding = setup.teams[2 - state.innings];
  if (batting === undefined || fielding === undefined) {
    throw new Error('The match setup needs two teams');
  }
  const delivery = deliveryFacts(outcome);

  const ballInOver = state.legalBallsInOver + (delivery.legal ? 1 : 0);
  const runs = state.runs + delivery.runs + delivery.extras;
  const wickets = state.wickets + (delivery.wicket ? 1 : 0);
  const ball: BallFacts = {
    innings: state.innings,
    over: state.over,
    ballInOver,
    legal: delivery.legal,
    runs: delivery.runs,
    extras: delivery.extras,
    extraType: delivery.extraType,
    wicket: delivery.wicket,
    batter: nameAt(batting.batters, state.striker),
    // Bowlers take turns, one over each.
    bowler: nameAt(fielding.bowlers, state.over - 1),
    scoreRuns: runs,
    scoreWickets: wickets,
  };

  const overRunsOut = legalBallsInInnings(state.over, ballInOver) === setup.oversPerInnings * 6;
  const targetPassed = state.firstInningsRuns !== null && runs > state.firstInningsRuns;
  const inningsComplete = wickets === ALL_OUT || overRunsOut || targetPassed;
  const overComplete = ballInOver === 6 || inningsComplete;
  const matchComplete = inningsComplete && state.innings === 2;

  if (matchComplete) {
    return { ball, next: initialState(), overComplete, inningsComplete, matchComplete };
  }
  if (inningsComplete) {
    const next: SimState = { ...initialState(), innings: 2, firstInningsRuns: runs };
    return { ball, next, overComplete, inningsComplete, matchComplete };
  }

  let { striker, nonStriker, nextBatter } = state;
  if (delivery.wicket) {
    // The striker is out; the next batter comes in and takes strike.
    striker = nextBatter;
    nextBatter += 1;
  }
  if (delivery.ranRuns % 2 === 1) {
    [striker, nonStriker] = [nonStriker, striker];
  }
  if (overComplete) {
    // End of the over: the bowling switches ends, so the batters swap.
    [striker, nonStriker] = [nonStriker, striker];
  }

  const next: SimState = {
    ...state,
    over: overComplete ? state.over + 1 : state.over,
    legalBallsInOver: overComplete ? 0 : ballInOver,
    deliveriesInOver: overComplete ? 0 : state.deliveriesInOver + 1,
    runs,
    wickets,
    striker,
    nonStriker,
    nextBatter,
  };
  return { ball, next, overComplete, inningsComplete, matchComplete };
}

// How often each outcome happens in the live loop (weights add up to 100).
export const OUTCOME_TABLE: readonly { weight: number; outcome: Outcome }[] = [
  { weight: 32, outcome: { kind: 'runs', runs: 0 } },
  { weight: 28, outcome: { kind: 'runs', runs: 1 } },
  { weight: 9, outcome: { kind: 'runs', runs: 2 } },
  { weight: 1, outcome: { kind: 'runs', runs: 3 } },
  { weight: 11, outcome: { kind: 'runs', runs: 4 } },
  { weight: 5, outcome: { kind: 'runs', runs: 6 } },
  { weight: 5, outcome: { kind: 'wicket' } },
  { weight: 4, outcome: { kind: 'wide' } },
  { weight: 2, outcome: { kind: 'noball', runs: 0 } },
  { weight: 1, outcome: { kind: 'noball', runs: 4 } },
  { weight: 1, outcome: { kind: 'bye', runs: 1 } },
  { weight: 1, outcome: { kind: 'legbye', runs: 1 } },
];

const TOTAL_WEIGHT = OUTCOME_TABLE.reduce((sum, entry) => sum + entry.weight, 0);

// random() returns a number in [0, 1), like Math.random. Walk the table until the
// running total of weights passes the picked point.
export function pickOutcome(random: () => number): Outcome {
  let point = random() * TOTAL_WEIGHT;
  for (const entry of OUTCOME_TABLE) {
    point -= entry.weight;
    if (point < 0) {
      return entry.outcome;
    }
  }
  // Only reachable through floating-point rounding at the very top of the range.
  const lastEntry = OUTCOME_TABLE[OUTCOME_TABLE.length - 1];
  if (lastEntry === undefined) {
    throw new Error('OUTCOME_TABLE is empty');
  }
  return lastEntry.outcome;
}
