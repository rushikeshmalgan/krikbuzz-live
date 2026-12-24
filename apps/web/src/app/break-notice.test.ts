import { expect, it } from 'vitest';
import { breakNotice } from './break-notice';
import type { Ball, Match } from './match';

const now = Date.parse('2026-12-24T14:00:00.000Z');
const inSeconds = (s: number) => new Date(now + s * 1000).toISOString();

function match(changes: Partial<Match>): Match {
  return {
    id: 'demo',
    cycle: 2,
    teamA: 'India',
    teamB: 'Australia',
    status: 'live',
    lastSeq: 60,
    ...changes,
  };
}

function ball(innings: 1 | 2, runs: number): Ball {
  return {
    seq: 30,
    cycle: 1,
    innings,
    over: 5,
    ballInOver: 6,
    legal: true,
    runs: 1,
    extras: 0,
    extraType: null,
    wicket: false,
    batter: 'A',
    bowler: 'B',
    score: { runs, wickets: 3, overs: '5.0', runRate: 8.2 },
    commentary: null,
    commentarySource: 'template',
  };
}

it('before a new match: a countdown in m:ss, rounded up, and the over to predict', () => {
  const upcoming = (s: number) => match({ status: 'upcoming', resumesAt: inSeconds(s) });

  expect(breakNotice(upcoming(19.2), [], now)).toBe('Next match in 0:20 · predict over 1 now');
  expect(breakNotice(upcoming(0.001), [], now)).toBe('Next match in 0:01 · predict over 1 now');
  expect(breakNotice(upcoming(75), [], now)).toBe('Next match in 1:15 · predict over 1 now');
});

it("in the innings break: the target, from innings 1's last ball", () => {
  const notice = breakNotice(
    match({ status: 'innings_break', resumesAt: inSeconds(8) }),
    [ball(1, 12), ball(1, 41)],
    now,
  );

  expect(notice).toBe('Innings break · target 42');
});

it('in the innings break with no innings 1 ball loaded: the target from the match', () => {
  const status = { status: 'innings_break', resumesAt: inSeconds(8) } as const;

  expect(breakNotice(match({ ...status, target: 30 }), [], now)).toBe('Innings break · target 30');
  expect(breakNotice(match(status), [], now)).toBe('Innings break');
});

it('nothing once resumesAt has passed, while live or stopped, or with no resumesAt', () => {
  expect(breakNotice(match({ status: 'upcoming', resumesAt: inSeconds(0) }), [], now)).toBeNull();
  expect(breakNotice(match({ status: 'live', resumesAt: null }), [], now)).toBeNull();
  expect(breakNotice(match({ status: 'stopped' }), [], now)).toBeNull();
  expect(breakNotice(match({ status: 'upcoming' }), [], now)).toBeNull();
});
