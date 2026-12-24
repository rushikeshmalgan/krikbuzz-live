// AI commentary (T-014, FR-AI-01). Every ball is stored with a template line; for a big moment,
// while someone is watching, this asks the LLM for a livelier line and swaps it in.
//
// The trade-offs (ARCHITECTURE decision log):
// - Big moments only: a wicket, a four, a six, the last ball of an over, the end of an innings
//   and the result. About a third of the balls; the rest keep their template line.
// - Only while at least one fan of the match is connected: nobody reads a line written for an
//   empty room, and the simulator bowls all day.
// - A daily budget (LLM_DAILY_BUDGET calls, default 300) so a free quota can't run out: when it
//   is used up, templates only until the next UTC day.
// - Fail open: the ball has already been stored and sent with its template line, so a slow,
//   failing or misbehaving LLM costs nothing but the AI line. 3 s at most per call.
// - Never in the ball's path: onBall is a simulator listener, registered after the ball
//   broadcast; it starts the call and returns at once, so the tick, the broadcast and the next
//   ball never wait for the LLM.
// - Checked like Ask's answers: a line with a number that isn't in the ball's facts, a player
//   who isn't in the match, or a predicted winner is thrown away.
// When a line is accepted it replaces the template in the balls row (commentary_source 'ai'),
// and only after that UPDATE (autocommitted) does the "commentary" message go out with the
// ball's seq: fans never see a line the database doesn't have.
import type { Pool } from 'pg';
import { errorLabel } from '../log.js';
import type { Hub } from '../realtime/hub.js';
import { teamSheet } from '../sim/teams.js';
import type { BallEvent, BallListener } from '../sim/simulator.js';
import type { DailyBudget } from './budget.js';
import { inventsNumbers, predictsAWinner, unknownPlayers } from './grounding.js';
import { completeInTime, type LlmProvider, type LlmRequest } from './provider.js';

export const COMMENTARY_TIMEOUT_MS = 3000;
// One line for the ball feed.
export const MAX_LINE_CHARS = 200;

export interface Commentator {
  // The simulator listener: returns at once; the AI line follows later, or never.
  onBall: BallListener;
  // No new calls; cancels the calls in progress and waits for them to end. server.close()
  // calls it before closing the pool.
  stop(): Promise<void>;
}

export function isBigMoment({
  ball,
  overComplete,
  inningsComplete,
  matchComplete,
}: BallEvent): boolean {
  return (
    ball.wicket ||
    ball.runs === 4 ||
    ball.runs === 6 ||
    overComplete ||
    inningsComplete ||
    matchComplete
  );
}

const SYSTEM = `You are a cricket commentator. Write one short line of live commentary, at most 25 words, for the ball described by the user.
Rules:
- Use only these facts. Never invent players, numbers or events.
- Use numbers only as the facts write them.
- Never predict who will win.
- Plain text: no hashtags, emojis or quotation marks.`;

// What the LLM is told about the ball: the teams, the ball number, the template line (which
// already gives the total and target at the end of an innings, and the result at the end of
// the match) and the score.
function ballFacts(event: BallEvent, teams: [string, string]): string {
  const { ball } = event;
  const number = `${ball.over - 1}.${ball.legal ? ball.ballInOver : ball.ballInOver + 1}`;
  const { runs, wickets, overs, runRate } = ball.score;
  // teams[0] bats in innings 1, teams[1] in innings 2.
  const [batting, bowling] = ball.innings === 1 ? teams : [teams[1], teams[0]];
  const lines = [
    `Innings ${ball.innings}: ${batting} batting, ${bowling} bowling.`,
    `Ball ${number}${ball.legal ? '' : ' (extra delivery)'}.`,
    `What happened: ${ball.commentary ?? ''}`,
    `Score after the ball: ${runs}/${wickets} after ${overs} overs${runRate === null ? '' : `, run rate ${runRate}`}.`,
  ];
  if (event.matchComplete) {
    lines.push('This ball ended the match.');
  } else if (event.inningsComplete) {
    lines.push('This ball ended the innings.');
  } else if (event.overComplete) {
    lines.push(`This ball ended over ${ball.over}.`);
  }
  return lines.join('\n');
}

// The first line only, without surrounding quotes, at most MAX_LINE_CHARS (cut at a word).
function tidy(text: string): string {
  const line = (text.trim().split('\n')[0] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
  if (line.length <= MAX_LINE_CHARS) {
    return line;
  }
  const cut = line.slice(0, MAX_LINE_CHARS - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${lastSpace > 0 ? cut.slice(0, lastSpace) : cut}…`;
}

export function createCommentator({
  pool,
  hub,
  provider,
  budget,
  teams,
  timeoutMs = COMMENTARY_TIMEOUT_MS,
}: {
  pool: Pool;
  hub: Pick<Hub, 'fanCount' | 'broadcast'>;
  provider: LlmProvider | null;
  budget: DailyBudget;
  // The match's two teams: the batting side's name, and the line-ups for the player check.
  teams: [string, string];
  timeoutMs?: number;
}): Commentator {
  const players = teams.flatMap((team) => {
    const sheet = teamSheet(team);
    return [...sheet.batters, ...sheet.bowlers];
  });
  const cancel = new AbortController();
  const inFlight = new Set<Promise<void>>();

  async function comment(llm: LlmProvider, event: BallEvent): Promise<void> {
    const facts = ballFacts(event, teams);
    const request: LlmRequest = { system: SYSTEM, user: facts, temperature: 0.8, maxTokens: 80 };
    const line = tidy(await completeInTime(llm, request, timeoutMs, cancel.signal));
    if (
      line === '' ||
      inventsNumbers(line, facts) ||
      unknownPlayers(line, players).length > 0 ||
      predictsAWinner(line, teams)
    ) {
      console.warn(
        `AI commentary rejected (not grounded); seq ${event.ball.seq} keeps its template`,
      );
      return;
    }
    const { seq, matchId } = event.ball;
    // Only over the template line: a ball already given an AI line is never rewritten.
    const { rowCount } = await pool.query(
      `UPDATE balls SET commentary = $3, commentary_source = 'ai'
       WHERE match_id = $1 AND seq = $2 AND commentary_source = 'template'`,
      [matchId, seq, line],
    );
    // No row: retention deleted the ball meanwhile (its cycle ended), so there is nothing to send.
    if (rowCount === 1 && !cancel.signal.aborted) {
      hub.broadcast(matchId, { type: 'commentary', seq, text: line, source: 'ai' });
    }
  }

  return {
    onBall(event) {
      // In this order, so a call is only counted against the budget when it is really made.
      if (
        provider === null ||
        cancel.signal.aborted ||
        !isBigMoment(event) ||
        hub.fanCount(event.ball.matchId) === 0 ||
        !budget.take()
      ) {
        return;
      }
      // Not awaited: the simulator's tick (and the next ball) must not wait for the LLM.
      const call = comment(provider, event)
        .catch((error: unknown) => {
          console.error(
            `AI commentary failed: ${errorLabel(error)}; seq ${event.ball.seq} keeps its template`,
          );
        })
        .finally(() => {
          inFlight.delete(call);
        });
      inFlight.add(call);
    },
    async stop() {
      cancel.abort();
      await Promise.all([...inFlight]);
    },
  };
}
