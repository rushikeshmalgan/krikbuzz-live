import { describe, expect, it } from 'vitest';
import { formatOvers, legalBallsInInnings, runRate } from './score.js';

describe('formatOvers (cricket notation, legal balls only)', () => {
  it.each([
    [0, '0.0'],
    [1, '0.1'],
    [5, '0.5'],
    [6, '1.0'],
    [16, '2.4'],
    [30, '5.0'],
  ])('%i legal balls is "%s"', (legalBalls, expected) => {
    expect(formatOvers(legalBalls)).toBe(expected);
  });
});

describe('runRate (runs × 6 / legal balls, 2 decimals)', () => {
  it('is null before the first legal ball', () => {
    expect(runRate(0, 0)).toBeNull();
    // A wide before any legal ball: runs on the board, still no run rate.
    expect(runRate(1, 0)).toBeNull();
  });

  it('matches the API_SPEC example: 27 runs in 2.4 overs is 10.13', () => {
    expect(runRate(27, 16)).toBe(10.13);
  });

  it.each([
    [6, 6, 6],
    [5, 1, 30],
    [0, 12, 0],
    [1, 7, 0.86], // 0.857… rounds up
    [10, 3, 20],
  ])('%i runs off %i legal balls is %d', (runs, legalBalls, expected) => {
    expect(runRate(runs, legalBalls)).toBe(expected);
  });
});

describe('legalBallsInInnings', () => {
  it('counts the completed overs plus the legal balls of the current over', () => {
    expect(legalBallsInInnings(1, 0)).toBe(0);
    expect(legalBallsInInnings(3, 4)).toBe(16);
    expect(legalBallsInInnings(5, 6)).toBe(30);
  });
});
