import { describe, expect, it } from 'vitest';
import { withRanks } from './leaderboard.js';

// The query hands over the fans sorted by points (highest first), then a stable order.
const fans = (...points: number[]) =>
  points.map((each, i) => ({ name: String.fromCharCode(65 + i), points: each }));

describe('withRanks (ties share a rank: 1, 2, 2, 4)', () => {
  it('gives equal totals the same rank, and the next total the rank after the tied places', () => {
    expect(withRanks(fans(13, 10, 10, 3)).map((e) => [e.rank, e.name])).toEqual([
      [1, 'A'],
      [2, 'B'],
      [2, 'C'],
      [4, 'D'],
    ]);
  });

  it('handles a three-way tie in the middle and a tie at the top', () => {
    expect(withRanks(fans(20, 7, 7, 7, 0)).map((e) => e.rank)).toEqual([1, 2, 2, 2, 5]);
    expect(withRanks(fans(10, 10, 3)).map((e) => e.rank)).toEqual([1, 1, 3]);
  });

  it('everyone level: everyone is first', () => {
    expect(withRanks(fans(0, 0, 0)).map((e) => e.rank)).toEqual([1, 1, 1]);
  });

  it('keeps the order and the fields it was given, with rank first', () => {
    const ranked = withRanks([{ userId: 'u1', name: 'Asha', points: 13 }]);

    expect(ranked).toEqual([{ rank: 1, userId: 'u1', name: 'Asha', points: 13 }]);
    expect(Object.keys(ranked[0] ?? {})).toEqual(['rank', 'userId', 'name', 'points']);
  });

  it('an empty list stays empty', () => {
    expect(withRanks([])).toEqual([]);
  });
});
