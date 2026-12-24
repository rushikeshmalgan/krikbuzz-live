// The template commentary line stored with every ball (commentary_source = 'template').
// Pure: built only from the ball and the state before it. While fans are watching,
// T-014 replaces it with an AI line after the ball is broadcast.
import type { BallFacts, BowlResult, MatchSetup, SimState } from './engine.js';
import { formatOvers, legalBallsInInnings } from './score.js';

// "1 run", "2 runs"; "1 wicket", "3 wickets".
function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Runs off the bat: a four and a six get their own words.
function batRuns(runs: number): string {
  if (runs === 4) return 'FOUR';
  if (runs === 6) return 'SIX';
  return count(runs, 'run');
}

// "FOUR!", "OUT!", "wide." Also used by Ask's facts (ai/facts.ts) to describe recent balls.
export function whatHappened(
  ball: Pick<BallFacts, 'extraType' | 'runs' | 'extras' | 'wicket'>,
): string {
  switch (ball.extraType) {
    case 'wide':
      return 'wide.';
    case 'noball':
      return ball.runs === 0 ? 'no-ball.' : `no-ball, ${batRuns(ball.runs)} off the bat.`;
    case 'bye':
      return `${count(ball.extras, 'bye')}.`;
    case 'legbye':
      return `${count(ball.extras, 'leg-bye')}.`;
    case null:
      break;
  }
  if (ball.wicket) return 'OUT!';
  if (ball.runs === 0) return 'no run.';
  if (ball.runs === 4 || ball.runs === 6) return `${batRuns(ball.runs)}!`;
  return `${batRuns(ball.runs)}.`;
}

// After innings 1: the total and what the chasing side needs.
function endOfInnings(ball: BallFacts, setup: MatchSetup): string {
  const [batting, chasing] = setup.teams;
  const overs = formatOvers(legalBallsInInnings(ball.over, ball.ballInOver));
  const total =
    ball.scoreWickets === 10
      ? `${batting.name} all out for ${ball.scoreRuns}`
      : `${batting.name} ${ball.scoreRuns}/${ball.scoreWickets}`;
  return `End of innings: ${total} (${overs} overs). ${chasing.name} need ${ball.scoreRuns + 1} to win.`;
}

// After innings 2: who won, and by how much.
function result(ball: BallFacts, firstInningsRuns: number, setup: MatchSetup): string {
  const [first, chasing] = setup.teams;
  if (ball.scoreRuns > firstInningsRuns) {
    return `${chasing.name} win by ${count(10 - ball.scoreWickets, 'wicket')}.`;
  }
  if (ball.scoreRuns === firstInningsRuns) {
    return 'Match tied.';
  }
  return `${first.name} win by ${count(firstInningsRuns - ball.scoreRuns, 'run')}.`;
}

// `before` is the state the ball was bowled from: its firstInningsRuns gives the result,
// because the state after the last ball of a match is already the next cycle's.
export function templateCommentary(
  before: SimState,
  bowled: BowlResult,
  setup: MatchSetup,
): string {
  const { ball } = bowled;
  const line = `${ball.bowler} to ${ball.batter}, ${whatHappened(ball)}`;
  if (bowled.matchComplete && before.firstInningsRuns !== null) {
    return `${line} ${result(ball, before.firstInningsRuns, setup)}`;
  }
  if (bowled.inningsComplete) {
    return `${line} ${endOfInnings(ball, setup)}`;
  }
  return line;
}
