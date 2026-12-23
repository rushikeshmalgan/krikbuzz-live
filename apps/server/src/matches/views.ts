// Database rows -> API objects (API_SPEC "Ball object" and the GET /api/matches entry).
// The REST feed and the WebSocket both use toBall, so the two can never differ.
import { parseState } from '../sim/engine.js';
import { formatOvers, legalBallsInInnings, runRate } from '../sim/score.js';

export interface Score {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number | null;
}

export interface BallRow {
  match_id: string;
  seq: string; // bigint: pg returns it as a string
  cycle: number;
  innings: number;
  over_no: number;
  ball_in_over: number;
  legal: boolean;
  runs: number;
  extras: number;
  extra_type: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  wicket: boolean;
  batter: string;
  bowler: string;
  score_runs: number;
  score_wkts: number;
  commentary: string | null;
  // Migration 002. NULL only for balls stored before it, which have no commentary either.
  commentary_source: 'template' | 'ai' | null;
  created_at: Date;
}

// The column list for SELECT ... and INSERT ... RETURNING, so every query returns a BallRow.
export const BALL_COLUMNS =
  'match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs, extras, extra_type, ' +
  'wicket, batter, bowler, score_runs, score_wkts, commentary, commentary_source, created_at';

export interface Ball {
  seq: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  legal: boolean;
  runs: number;
  extras: number;
  extraType: BallRow['extra_type'];
  wicket: boolean;
  batter: string;
  bowler: string;
  score: Score;
  commentary: string | null;
  // 'template' when the ball is stored; 'ai' once T-014 replaces the line.
  commentarySource: BallRow['commentary_source'];
  createdAt: string;
}

function score(runs: number, wickets: number, legalBalls: number): Score {
  return { runs, wickets, overs: formatOvers(legalBalls), runRate: runRate(runs, legalBalls) };
}

export function toBall(row: BallRow): Ball {
  // The score's overs come from the ball's own position: ball_in_over already counts
  // only legal balls (a wide keeps the count before it), so no extra column is needed.
  const legalBalls = legalBallsInInnings(row.over_no, row.ball_in_over);
  return {
    // Number() is exact up to 2^53; at one ball every 2.5 s that is millions of years away.
    seq: Number(row.seq),
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over_no,
    ballInOver: row.ball_in_over,
    legal: row.legal,
    runs: row.runs,
    extras: row.extras,
    extraType: row.extra_type,
    wicket: row.wicket,
    batter: row.batter,
    bowler: row.bowler,
    score: score(row.score_runs, row.score_wkts, legalBalls),
    commentary: row.commentary,
    commentarySource: row.commentary_source,
    createdAt: row.created_at.toISOString(),
  };
}

export interface MatchRow {
  id: string;
  team_a: string;
  team_b: string;
  status: 'live' | 'stopped';
  cycle: number;
  last_seq: string;
  state: unknown;
}

export const MATCH_COLUMNS = 'id, team_a, team_b, status, cycle, last_seq, state';

export interface MatchSummary {
  id: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'stopped';
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  score: Score;
  target: number | null;
  lastSeq: number;
}

// innings, battingTeam and score describe the innings the next delivery belongs to,
// read from the simulator state saved with the last ball.
export function toMatchSummary(row: MatchRow): MatchSummary {
  const state = parseState(row.state);
  return {
    id: row.id,
    teamA: row.team_a,
    teamB: row.team_b,
    status: row.status,
    cycle: row.cycle,
    innings: state.innings,
    battingTeam: state.innings === 1 ? row.team_a : row.team_b,
    score: score(
      state.runs,
      state.wickets,
      legalBallsInInnings(state.over, state.legalBallsInOver),
    ),
    target: state.firstInningsRuns === null ? null : state.firstInningsRuns + 1,
    lastSeq: Number(row.last_seq),
  };
}
