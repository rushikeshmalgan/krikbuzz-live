import { describe, expect, it } from 'vitest';
import { initialState, type SimState } from '../sim/engine.js';
import { isOverOpen } from './lock.js';

// matches.state describes the NEXT delivery: its innings and over, and how many deliveries
// (legal or not) that over has had so far.
function next(innings: 1 | 2, over: number, deliveriesInOver: number): SimState {
  return { ...initialState(), innings, over, deliveriesInOver };
}

describe('isOverOpen (FR-PRED-03)', () => {
  it('a new cycle: every over of both innings is open', () => {
    expect(isOverOpen(initialState(), { innings: 1, over: 1 })).toBe(true);
    expect(isOverOpen(initialState(), { innings: 2, over: 5 })).toBe(true);
  });

  it('the next over is open until its first delivery', () => {
    expect(isOverOpen(next(1, 3, 0), { innings: 1, over: 3 })).toBe(true);
  });

  it('the current over is locked once a delivery has been bowled in it', () => {
    expect(isOverOpen(next(1, 3, 1), { innings: 1, over: 3 })).toBe(false);
    expect(isOverOpen(next(1, 3, 6), { innings: 1, over: 3 })).toBe(false);
  });

  it('a wide or no-ball as the first delivery locks the over too (deliveries, not legal balls)', () => {
    const afterWide: SimState = { ...next(1, 3, 1), legalBallsInOver: 0 };

    expect(isOverOpen(afterWide, { innings: 1, over: 3 })).toBe(false);
  });

  it('earlier overs of the innings are locked', () => {
    expect(isOverOpen(next(1, 3, 0), { innings: 1, over: 2 })).toBe(false);
    expect(isOverOpen(next(1, 3, 0), { innings: 1, over: 1 })).toBe(false);
  });

  it('later overs of the innings are open, even while the current over is under way', () => {
    expect(isOverOpen(next(1, 3, 4), { innings: 1, over: 4 })).toBe(true);
    expect(isOverOpen(next(1, 3, 4), { innings: 1, over: 5 })).toBe(true);
  });

  it('during innings 1, any over of innings 2 is open', () => {
    expect(isOverOpen(next(1, 5, 3), { innings: 2, over: 1 })).toBe(true);
  });

  it('during innings 2, every over of innings 1 is locked, even one never bowled', () => {
    // Innings 1 may have ended early (all out in over 3): over 5 will never be bowled.
    expect(isOverOpen(next(2, 1, 0), { innings: 1, over: 5 })).toBe(false);
  });
});
