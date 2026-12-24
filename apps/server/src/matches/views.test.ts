import { describe, expect, it } from 'vitest';
import { initialState, type SimState } from '../sim/engine.js';
import { toBall, toMatchSummary, type BallRow, type MatchRow } from './views.js';

const row: BallRow = {
  match_id: 'demo',
  seq: '1042', // pg returns bigint columns as strings
  cycle: 3,
  innings: 1,
  over_no: 3,
  ball_in_over: 4,
  legal: true,
  runs: 4,
  extras: 0,
  extra_type: null,
  wicket: false,
  batter: 'K. Dhanraj',
  bowler: 'C. Prescott',
  score_runs: 27,
  score_wkts: 1,
  commentary: 'C. Prescott to K. Dhanraj, FOUR!',
  commentary_source: 'template',
  created_at: new Date('2026-12-22T10:00:00.000Z'),
};

describe('toBall (API_SPEC Ball object, same in REST and WebSocket)', () => {
  it('matches the API_SPEC example: seq is a number, the score has overs and run rate', () => {
    expect(toBall(row)).toEqual({
      seq: 1042,
      matchId: 'demo',
      cycle: 3,
      innings: 1,
      over: 3,
      ballInOver: 4,
      legal: true,
      runs: 4,
      extras: 0,
      extraType: null,
      wicket: false,
      batter: 'K. Dhanraj',
      bowler: 'C. Prescott',
      score: { runs: 27, wickets: 1, overs: '2.4', runRate: 10.13 },
      commentary: 'C. Prescott to K. Dhanraj, FOUR!',
      commentarySource: 'template',
      createdAt: '2026-12-22T10:00:00.000Z',
    });
  });

  it('a ball stored before migration 002 has no commentary and no source', () => {
    const old = { ...row, commentary: null, commentary_source: null };

    expect(toBall(old)).toMatchObject({ commentary: null, commentarySource: null });
  });

  it('a wide before the first legal ball of over 3 shows "2.0" overs', () => {
    const wide = {
      ...row,
      ball_in_over: 0,
      legal: false,
      runs: 0,
      extras: 1,
      extra_type: 'wide' as const,
    };

    expect(toBall(wide).score.overs).toBe('2.0');
  });

  it('a wide before any legal ball of the innings has no run rate yet', () => {
    const first = {
      ...row,
      over_no: 1,
      ball_in_over: 0,
      legal: false,
      score_runs: 1,
      score_wkts: 0,
    };

    expect(toBall(first).score).toEqual({ runs: 1, wickets: 0, overs: '0.0', runRate: null });
  });
});

describe('toMatchSummary (one entry of GET /api/matches)', () => {
  const breaks = { preMatchMs: 20_000, inningsBreakMs: 10_000 };
  const match = (
    state: SimState | Record<string, never>,
    extra: Partial<MatchRow> = {},
  ): MatchRow => ({
    id: 'demo',
    team_a: 'India',
    team_b: 'Australia',
    status: 'live',
    cycle: 3,
    last_seq: '1042',
    state,
    last_ball_at: null,
    ...extra,
  });

  it('a new cycle ({} in the database) is innings 1 at 0/0, no run rate, no target', () => {
    expect(toMatchSummary(match({}), breaks)).toEqual({
      id: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      status: 'live',
      resumesAt: null,
      cycle: 3,
      innings: 1,
      battingTeam: 'India',
      score: { runs: 0, wickets: 0, overs: '0.0', runRate: null },
      target: null,
      lastSeq: 1042,
    });
  });

  it('mid-innings: the score of the innings in progress', () => {
    const state = { ...initialState(), over: 3, legalBallsInOver: 4, runs: 27, wickets: 1 };

    expect(toMatchSummary(match(state), breaks).score).toEqual({
      runs: 27,
      wickets: 1,
      overs: '2.4',
      runRate: 10.13,
    });
  });

  it('innings 2: Australia bats and the target is the first-innings total + 1', () => {
    const state = { ...initialState(), innings: 2 as const, firstInningsRuns: 45 };

    expect(toMatchSummary(match(state), breaks)).toMatchObject({
      innings: 2,
      battingTeam: 'Australia',
      target: 46,
    });
  });

  it('in the innings break: innings_break, with resumesAt 10 s after the last ball', () => {
    const state = { ...initialState(), innings: 2 as const, firstInningsRuns: 45 };
    const lastBall = new Date('2026-12-24T14:00:00.000Z');
    const now = new Date('2026-12-24T14:00:04.000Z');

    expect(toMatchSummary(match(state, { last_ball_at: lastBall }), breaks, now)).toMatchObject({
      status: 'innings_break',
      resumesAt: '2026-12-24T14:00:10.000Z',
      innings: 2,
      target: 46,
    });
  });

  it('a stopped match shows stopped, even in a break', () => {
    const lastBall = new Date('2026-12-24T14:00:00.000Z');
    const now = new Date('2026-12-24T14:00:04.000Z');
    const row = match(initialState(), { status: 'stopped', last_ball_at: lastBall });

    expect(toMatchSummary(row, breaks, now)).toMatchObject({ status: 'stopped', resumesAt: null });
  });
});
