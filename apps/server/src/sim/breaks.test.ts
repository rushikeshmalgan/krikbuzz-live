import { describe, expect, it } from 'vitest';
import { breakAfterBall, breakAt, NO_BREAKS, type Breaks } from './breaks.js';
import { initialState, type SimState } from './engine.js';

const breaks: Breaks = { preMatchMs: 20_000, inningsBreakMs: 10_000 };
const at = (iso: string): Date => new Date(iso);
const lastBall = at('2026-12-24T14:00:00.000Z');

// The state saved by the ball that ended innings 1: innings 2 about to start.
const inningsTwoStart: SimState = { ...initialState(), innings: 2, firstInningsRuns: 41 };
// The state saved by a cycle's result ball: a fresh state, written out in full.
const newCycleStart: SimState = initialState();

describe('breakAfterBall: the break a ball starts', () => {
  const plain = { inningsComplete: false, matchComplete: false };
  const endOfInnings1 = { inningsComplete: true, matchComplete: false };
  const result = { inningsComplete: true, matchComplete: true };

  it('the ball that ends innings 1 starts the innings break: INNINGS_BREAK_MS from it', () => {
    expect(breakAfterBall(endOfInnings1, lastBall, breaks)).toEqual({
      status: 'innings_break',
      resumesAt: at('2026-12-24T14:00:10.000Z'),
    });
  });

  it("a cycle's result starts the pre-match break: PRE_MATCH_MS from it", () => {
    expect(breakAfterBall(result, lastBall, breaks)).toEqual({
      status: 'upcoming',
      resumesAt: at('2026-12-24T14:00:20.000Z'),
    });
  });

  it('any other ball starts none', () => {
    expect(breakAfterBall(plain, lastBall, breaks)).toBeNull();
  });

  it('a break of 0 ms is no break', () => {
    expect(breakAfterBall(result, lastBall, NO_BREAKS)).toBeNull();
    expect(breakAfterBall(endOfInnings1, lastBall, NO_BREAKS)).toBeNull();
  });
});

describe('breakAt: the break a match is in, from its saved state and last ball', () => {
  it('innings 2 not started and its break not over: innings_break until last ball + INNINGS_BREAK_MS', () => {
    expect(breakAt(inningsTwoStart, lastBall, breaks, at('2026-12-24T14:00:03.000Z'))).toEqual({
      status: 'innings_break',
      resumesAt: at('2026-12-24T14:00:10.000Z'),
    });
  });

  it('a new cycle not started, after a result: upcoming until last ball + PRE_MATCH_MS', () => {
    expect(breakAt(newCycleStart, lastBall, breaks, at('2026-12-24T14:00:19.999Z'))).toEqual({
      status: 'upcoming',
      resumesAt: at('2026-12-24T14:00:20.000Z'),
    });
  });

  it('once resumesAt has come, play is due: no break', () => {
    expect(breakAt(newCycleStart, lastBall, breaks, at('2026-12-24T14:00:20.000Z'))).toBeNull();
    expect(breakAt(inningsTwoStart, lastBall, breaks, at('2026-12-24T14:05:00.000Z'))).toBeNull();
  });

  it("'{}' (the seed, or /simulate reset) starts at once: no break", () => {
    expect(breakAt({}, lastBall, breaks, at('2026-12-24T14:00:01.000Z'))).toBeNull();
  });

  it('an innings under way is never a break, even at a new over', () => {
    const now = at('2026-12-24T14:00:01.000Z');
    const midOver: SimState = { ...initialState(), legalBallsInOver: 2, deliveriesInOver: 2 };
    const overTwo: SimState = { ...initialState(), over: 2, runs: 7 };
    const wideFirst: SimState = { ...inningsTwoStart, deliveriesInOver: 1, runs: 1 };

    expect(breakAt(midOver, lastBall, breaks, now)).toBeNull();
    expect(breakAt(overTwo, lastBall, breaks, now)).toBeNull();
    expect(breakAt(wideFirst, lastBall, breaks, now)).toBeNull();
  });

  it('no last ball (nothing bowled yet): no break', () => {
    expect(breakAt(newCycleStart, null, breaks, at('2026-12-24T14:00:01.000Z'))).toBeNull();
  });

  it('breaks of 0 ms: never a break', () => {
    expect(breakAt(newCycleStart, lastBall, NO_BREAKS, lastBall)).toBeNull();
  });
});
