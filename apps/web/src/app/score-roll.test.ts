import { expect, it } from 'vitest';
import { rollDigits } from './score-roll';

const rolling = (before: string | null, after: string) =>
  rollDigits(before, after).map(({ char, from }) => (from === null ? char : `${from}>${char}`));

it('rolls nothing on first show', () => {
  expect(rolling(null, '142')).toEqual(['1', '4', '2']);
});

it('rolls only the digits whose place changed', () => {
  expect(rolling('142', '146')).toEqual(['1', '4', '2>6']);
  expect(rolling('142', '150')).toEqual(['1', '4>5', '2>0']);
  expect(rolling('7', '7')).toEqual(['7']);
});

it('rolls a new place in from blank', () => {
  expect(rolling('99', '100')).toEqual(['>1', '9>0', '9>0']);
  expect(rolling('9', '10')).toEqual(['>1', '9>0']);
});

it('matches by place when the number gets shorter', () => {
  // A new innings: 150 runs back to 0.
  expect(rolling('150', '0')).toEqual(['0']);
  expect(rolling('152', '1')).toEqual(['2>1']);
});
