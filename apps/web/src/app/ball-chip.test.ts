import { expect, it } from 'vitest';
import { chipKind } from './ball-chip';
import type { Ball } from './match';

const ball = (changes: Partial<Ball>) =>
  chipKind({ wicket: false, extraType: null, runs: 0, extras: 0, ...changes });

it('shows a dot ball, runs and boundaries off the bat', () => {
  expect(ball({})).toBe('dot');
  expect(ball({ runs: 1 })).toBe('run');
  expect(ball({ runs: 3 })).toBe('run');
  expect(ball({ runs: 4 })).toBe('four');
  expect(ball({ runs: 6 })).toBe('six');
});

it('puts a wicket above everything else', () => {
  expect(ball({ wicket: true })).toBe('wicket');
  expect(ball({ wicket: true, extraType: 'noball', extras: 1 })).toBe('wicket');
});

it('labels wides and no-balls, even with runs off the bat', () => {
  expect(ball({ extraType: 'wide', extras: 1 })).toBe('extra');
  expect(ball({ extraType: 'noball', extras: 1, runs: 4 })).toBe('extra');
});

it('shows byes and leg byes as runs, not dots', () => {
  expect(ball({ extraType: 'bye', extras: 2 })).toBe('run');
  expect(ball({ extraType: 'legbye', extras: 1 })).toBe('run');
});
