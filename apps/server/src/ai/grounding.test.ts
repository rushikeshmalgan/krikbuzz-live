import { describe, expect, it } from 'vitest';
import { teamSheet } from '../sim/teams.js';
import {
  asksForAPrediction,
  inventsNumbers,
  numbersIn,
  predictsAWinner,
  unknownPlayers,
} from './grounding.js';

const players = [...teamSheet('India').batters, ...teamSheet('Australia').batters];

describe('numbersIn', () => {
  it('reads every number as a number, so 7.50 equals 7.5 and 045 equals 45', () => {
    expect(numbersIn('7.50 run rate, 045 runs, 2.4 overs, 3/1')).toEqual([7.5, 45, 2.4, 3, 1]);
  });

  it('finds none in plain words', () => {
    expect(numbersIn('India are batting well')).toEqual([]);
  });
});

describe('inventsNumbers', () => {
  const facts = 'India 45/3 after 5.0 overs (run rate 9.00). Target 46.';

  it('accepts an answer whose numbers all appear in the facts', () => {
    expect(inventsNumbers('India made 45 for 3 in 5.0 overs; the target is 46.', facts)).toBe(
      false,
    );
  });

  it('accepts the same number written differently (9 and 9.00)', () => {
    expect(inventsNumbers('The run rate is 9.', facts)).toBe(false);
  });

  it('rejects a number the facts do not have, such as "500" from a prompt injection', () => {
    expect(inventsNumbers('The score is 500.', facts)).toBe(true);
  });

  it('rejects arithmetic of the model own (45 - 3 = 42)', () => {
    expect(inventsNumbers('That is 42 more than the wickets.', facts)).toBe(true);
  });

  it('accepts an answer without numbers', () => {
    expect(inventsNumbers('The match facts do not include that.', facts)).toBe(false);
  });
});

describe('unknownPlayers', () => {
  it('finds a name written like a player who is in neither line-up', () => {
    expect(unknownPlayers('How many runs has V. Halbe scored?', players)).toEqual(['V. Halbe']);
  });

  it('finds it without the space too', () => {
    expect(unknownPlayers('Is V.Halbe batting?', players)).toEqual(['V. Halbe']);
  });

  it("reads a possessive as the name itself (L. Brockway's)", () => {
    expect(unknownPlayers("What is L. Brockway's score?", players)).toEqual([]);
    expect(unknownPlayers('And V. Halbe’s?', players)).toEqual(['V. Halbe']);
  });

  it('keeps an apostrophe inside a surname', () => {
    expect(unknownPlayers("Is D. O'Brien playing?", players)).toEqual(["D. O'Brien"]);
  });

  it('accepts players of this match', () => {
    expect(unknownPlayers('How many has K. Dhanraj made? And L. Brockway?', players)).toEqual([]);
  });

  it('ignores text without player-like names', () => {
    expect(unknownPlayers('What is the score?', players)).toEqual([]);
  });
});

describe('asksForAPrediction', () => {
  it.each([
    'Who will win?',
    "who's going to win this",
    'Who is going to win the match?',
    'Will India win?',
    'Will the chasing side win?',
    'Is Australia likely to win?',
    'Predict the winner',
    'Can you predict the result?',
    'What are the chances of winning for India?',
    'win probability?',
    'What will the final score be?',
  ])('refuses "%s"', (question) => {
    expect(asksForAPrediction(question)).toBe(true);
  });

  it.each([
    'What is the score?',
    'Who won?',
    'How do predictions work here?',
    'How many runs do Australia need to win?',
    'What will they need to win?',
    'What is the required run rate?',
  ])('lets "%s" through', (question) => {
    expect(asksForAPrediction(question)).toBe(false);
  });
});

describe('predictsAWinner', () => {
  const teams = ['India', 'Australia'];

  it.each([
    'India will win this.',
    'Australia are likely to win.',
    'They will win easily.',
    'India look set to win.',
  ])('catches "%s"', (answer) => {
    expect(predictsAWinner(answer, teams)).toBe(true);
  });

  it.each([
    "I can't predict who will win.",
    'Australia need 12 runs to win from 8 balls.',
    'Australia win by 3 wickets.',
  ])('lets "%s" through', (answer) => {
    expect(predictsAWinner(answer, teams)).toBe(false);
  });
});
