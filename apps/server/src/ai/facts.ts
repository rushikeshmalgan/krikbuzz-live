// The facts Ask (T-015) answers from, and nothing else: the current cycle of one match, read
// with SQL in ONE statement (one round trip), then written out as plain lines of text. The
// prompt carries that text, and the grounding check (grounding.ts) accepts only numbers that
// appear in it. Run rates come from the same helpers as the REST and WebSocket balls, so Ask
// can never disagree with the scoreboard.
// The line-ups come from the fixed team sheets (sim/teams.ts), keyed by the team names in the
// matches row: they tell "not playing in this match" apart from "hasn't batted yet".
import type { Pool } from 'pg';
import { z } from 'zod';
import { breakAt, NO_BREAKS, type Breaks, type BreakStatus } from '../sim/breaks.js';
import { whatHappened } from '../sim/commentary.js';
import { parseState, type TeamSheet } from '../sim/engine.js';
import { formatOvers, runRate } from '../sim/score.js';
import { teamSheet } from '../sim/teams.js';

export interface Chase {
  target: number;
  runsNeeded: number;
  ballsLeft: number;
  requiredRate: number | null;
}

// The innings being played now, for Ask's fixed answers (no LLM needed).
export interface Situation {
  innings: 1 | 2;
  battingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number | null; // null before the innings' first legal ball
  started: boolean; // false before the match's first ball (a wide counts)
  chase: Chase | null; // innings 2 only
  // A break between play right now, as GET /api/matches shows it, with the whole seconds until
  // the next ball. Absent or null while play is on or due, or the admin has stopped the match.
  pause?: { status: BreakStatus; secondsLeft: number } | null;
}

export interface MatchFacts {
  teams: [string, string];
  // Everyone in either line-up.
  players: string[];
  situation: Situation;
  // Every fact, one per line: what the LLM may use.
  text: string;
}

// b is the current cycle's balls (at most two innings of overs_per_innings overs). Each
// subquery turns its rows into one JSON array, so the whole answer is one row:
// - innings: the score after its latest ball, legal balls and extras;
// - batters: runs off the bat, balls faced (everything but wides), fours, sixes, out;
// - bowlers: legal balls, runs conceded (off the bat plus wides and no-balls; byes and leg-byes
//   don't count against the bowler) and wickets;
// - recent: the last 12 balls, oldest first.
const FACTS_SQL = `
  WITH m AS (
    SELECT id, team_a, team_b, status, cycle, overs_per_innings, state, last_seq
    FROM matches WHERE id = $1
  ), b AS (
    SELECT balls.* FROM balls JOIN m ON balls.match_id = m.id AND balls.cycle = m.cycle
  )
  SELECT m.team_a, m.team_b, m.status, m.overs_per_innings, m.state,
    -- The latest ball, of any cycle: when a break began (sim/breaks.ts).
    (SELECT created_at FROM balls WHERE balls.match_id = m.id AND balls.seq = m.last_seq)
      AS last_ball_at,
    (SELECT coalesce(json_agg(t ORDER BY t.innings), '[]'::json) FROM (
       SELECT innings,
              (array_agg(score_runs ORDER BY seq DESC))[1] AS runs,
              (array_agg(score_wkts ORDER BY seq DESC))[1] AS wickets,
              count(*) FILTER (WHERE legal) AS legal_balls,
              sum(extras) AS extras
       FROM b GROUP BY innings) t) AS innings,
    (SELECT coalesce(json_agg(t ORDER BY t.innings, t.first_seq), '[]'::json) FROM (
       SELECT innings, batter AS name, min(seq) AS first_seq,
              sum(runs) AS runs,
              count(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide') AS balls,
              count(*) FILTER (WHERE runs = 4) AS fours,
              count(*) FILTER (WHERE runs = 6) AS sixes,
              bool_or(wicket) AS out
       FROM b GROUP BY innings, batter) t) AS batters,
    (SELECT coalesce(json_agg(t ORDER BY t.innings, t.first_seq), '[]'::json) FROM (
       SELECT innings, bowler AS name, min(seq) AS first_seq,
              count(*) FILTER (WHERE legal) AS legal_balls,
              sum(runs) + coalesce(sum(extras) FILTER (WHERE extra_type IN ('wide', 'noball')), 0)
                AS runs,
              count(*) FILTER (WHERE wicket) AS wickets
       FROM b GROUP BY innings, bowler) t) AS bowlers,
    (SELECT coalesce(json_agg(t ORDER BY t.seq), '[]'::json) FROM (
       SELECT seq, innings, over_no, ball_in_over, legal, runs, extras, extra_type, wicket,
              batter, bowler, score_runs, score_wkts
       FROM b ORDER BY seq DESC LIMIT 12) t) AS recent
  FROM m`;

interface FactsRow {
  team_a: string;
  team_b: string;
  status: string;
  overs_per_innings: number;
  state: unknown;
  last_ball_at?: Date | null;
  innings: unknown;
  batters: unknown;
  bowlers: unknown;
  recent: unknown;
}

const inningsTotals = z.object({
  innings: z.number(),
  runs: z.number(),
  wickets: z.number(),
  legal_balls: z.number(),
  extras: z.number(),
});
type InningsTotals = z.infer<typeof inningsTotals>;

const batterTotals = z.object({
  innings: z.number(),
  name: z.string(),
  runs: z.number(),
  balls: z.number(),
  fours: z.number(),
  sixes: z.number(),
  out: z.boolean(),
});

const bowlerTotals = z.object({
  innings: z.number(),
  name: z.string(),
  legal_balls: z.number(),
  runs: z.number(),
  wickets: z.number(),
});

const recentBall = z.object({
  innings: z.number(),
  over_no: z.number(),
  ball_in_over: z.number(),
  legal: z.boolean(),
  runs: z.number(),
  extras: z.number(),
  extra_type: z.enum(['wide', 'noball', 'bye', 'legbye']).nullable(),
  wicket: z.boolean(),
  batter: z.string(),
  bowler: z.string(),
  score_runs: z.number(),
  score_wkts: z.number(),
});

// "1 run", "2 runs"; "1 six", "2 sixes".
function count(n: number, word: string, plural = `${word}s`): string {
  return `${n} ${n === 1 ? word : plural}`;
}

const playersOf = (sheet: TeamSheet): string[] => [
  ...new Set([...sheet.batters, ...sheet.bowlers]),
];

const nameAt = (list: string[], index: number): string => list[index % list.length] ?? 'unknown';

function chaseOf(target: number, now: InningsTotals, oversPerInnings: number): Chase {
  const runsNeeded = Math.max(0, target - now.runs);
  const ballsLeft = Math.max(0, oversPerInnings * 6 - now.legal_balls);
  return { target, runsNeeded, ballsLeft, requiredRate: runRate(runsNeeded, ballsLeft) };
}

function inningsLine(innings: number, team: string, totals: InningsTotals, now: boolean): string {
  const overs = formatOvers(totals.legal_balls);
  const extras = totals.extras > 0 ? ` (extras ${totals.extras})` : '';
  const rate = runRate(totals.runs, totals.legal_balls);
  const score = `${team} ${totals.runs}/${totals.wickets} ${now ? 'after' : 'in'} ${overs} overs`;
  return `Innings ${innings} (${now ? 'now' : 'complete'}): ${score}${extras}, ${rate === null ? 'no run rate yet' : `run rate ${rate}`}.`;
}

function batterText(batter: z.infer<typeof batterTotals>): string {
  const boundaries = [
    batter.fours > 0 ? count(batter.fours, 'four') : null,
    batter.sixes > 0 ? count(batter.sixes, 'six', 'sixes') : null,
  ].filter((part) => part !== null);
  const hit = boundaries.length > 0 ? ` (${boundaries.join(', ')})` : '';
  return `${batter.name} ${count(batter.runs, 'run')} off ${count(batter.balls, 'ball')}${hit}, ${batter.out ? 'out' : 'not out'}`;
}

function bowlerText(bowler: z.infer<typeof bowlerTotals>): string {
  return `${bowler.name} ${formatOvers(bowler.legal_balls)} overs, ${count(bowler.runs, 'run')}, ${count(bowler.wickets, 'wicket')}`;
}

// "Innings 1, ball 0.3: A. Thornbury to A. Sathe, OUT! Score 6/1." The ball number is in
// cricket notation (completed overs . ball); a wide or no-ball carries the number of the ball
// still to come.
function ballText(ball: z.infer<typeof recentBall>): string {
  const number = `${ball.over_no - 1}.${ball.legal ? ball.ball_in_over : ball.ball_in_over + 1}`;
  const happened = whatHappened({
    extraType: ball.extra_type,
    runs: ball.runs,
    extras: ball.extras,
    wicket: ball.wicket,
  });
  return `Innings ${ball.innings}, ball ${number}${ball.legal ? '' : ' (extra delivery)'}: ${ball.bowler} to ${ball.batter}, ${happened} Score ${ball.score_runs}/${ball.score_wkts}.`;
}

function factsFrom(row: FactsRow, breaks: Breaks, at: Date): MatchFacts {
  const state = parseState(row.state);
  const teams: [string, string] = [row.team_a, row.team_b];
  const sheets = [teamSheet(row.team_a), teamSheet(row.team_b)] as const;
  const innings = z.array(inningsTotals).parse(row.innings);
  const batters = z.array(batterTotals).parse(row.batters);
  const bowlers = z.array(bowlerTotals).parse(row.bowlers);
  const recent = z.array(recentBall).parse(row.recent);

  const totalsOf = (number: number): InningsTotals =>
    innings.find((totals) => totals.innings === number) ?? {
      innings: number,
      runs: 0,
      wickets: 0,
      legal_balls: 0,
      extras: 0,
    };
  // teams[0] bats in innings 1, teams[1] in innings 2 (as in the engine).
  const sides = (innings: 1 | 2): { batting: string; bowling: string } =>
    innings === 1
      ? { batting: teams[0], bowling: teams[1] }
      : { batting: teams[1], bowling: teams[0] };
  const now = totalsOf(state.innings);
  const battingTeam = sides(state.innings).batting;
  const battingSheet = state.innings === 1 ? sheets[0] : sheets[1];
  const chase =
    state.innings === 2 && state.firstInningsRuns !== null
      ? chaseOf(state.firstInningsRuns + 1, now, row.overs_per_innings)
      : null;

  const current =
    row.status === 'live' ? breakAt(row.state, row.last_ball_at ?? null, breaks, at) : null;
  const pause =
    current === null
      ? null
      : {
          status: current.status,
          secondsLeft: Math.max(1, Math.ceil((current.resumesAt.getTime() - at.getTime()) / 1000)),
        };
  const status =
    row.status !== 'live'
      ? 'stopped (paused by the admin)'
      : pause === null
        ? 'live'
        : pause.status === 'upcoming'
          ? `break before the next match, whose first ball is due in ${count(pause.secondsLeft, 'second')}`
          : `innings break; innings 2 starts in ${count(pause.secondsLeft, 'second')}`;
  const lines = [
    `Match: ${teams[0]} v ${teams[1]}, ${row.overs_per_innings} overs per innings. Status: ${status}.`,
    ...sheets.map((sheet) => `Players, ${sheet.name}: ${playersOf(sheet).join(', ')}.`),
  ];
  if (state.innings === 2) {
    lines.push(inningsLine(1, teams[0], totalsOf(1), false));
  }
  lines.push(inningsLine(state.innings, battingTeam, now, true));
  if (chase !== null) {
    const rate = chase.requiredRate === null ? '' : `, required run rate ${chase.requiredRate}`;
    lines.push(
      `Target ${chase.target}: ${battingTeam} need ${count(chase.runsNeeded, 'run')} from ${count(chase.ballsLeft, 'ball')}${rate}.`,
    );
  }
  lines.push(
    `At the crease: ${nameAt(battingSheet.batters, state.striker)} (on strike) and ${nameAt(battingSheet.batters, state.nonStriker)}.`,
  );
  for (const number of [1, 2] as const) {
    const batted = batters.filter((batter) => batter.innings === number);
    const { batting, bowling } = sides(number);
    if (batted.length > 0) {
      lines.push(`Batting, innings ${number} (${batting}): ${batted.map(batterText).join('; ')}.`);
    }
    const bowled = bowlers.filter((bowler) => bowler.innings === number);
    if (bowled.length > 0) {
      lines.push(`Bowling, innings ${number} (${bowling}): ${bowled.map(bowlerText).join('; ')}.`);
    }
  }
  if (recent.length === 0) {
    lines.push('No ball has been bowled yet in this match.');
  } else {
    lines.push(`Last ${count(recent.length, 'ball')}, oldest first:`);
    lines.push(...recent.map((ball) => `- ${ballText(ball)}`));
  }

  return {
    teams,
    players: [...new Set(sheets.flatMap(playersOf))],
    situation: {
      innings: state.innings,
      battingTeam,
      runs: now.runs,
      wickets: now.wickets,
      overs: formatOvers(now.legal_balls),
      runRate: runRate(now.runs, now.legal_balls),
      started: recent.length > 0,
      chase,
      pause,
    },
    text: lines.join('\n'),
  };
}

// null when the match doesn't exist.
// breaks: PRE_MATCH_MS and INNINGS_BREAK_MS (server.ts passes the config), to tell a break from
// a match about to start.
export async function loadFacts(
  pool: Pool,
  matchId: string,
  breaks: Breaks = NO_BREAKS,
  at: Date = new Date(),
): Promise<MatchFacts | null> {
  const { rows } = await pool.query<FactsRow>(FACTS_SQL, [matchId]);
  const row = rows[0];
  return row === undefined ? null : factsFrom(row, breaks, at);
}
