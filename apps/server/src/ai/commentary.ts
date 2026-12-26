// AI commentary (T-014, FR-AI-01). Every ball is stored with a template line; while someone is
// watching, this asks the LLM for livelier lines and swaps them in. Since 25 Dec one call covers
// every ball since the last call: a batch.
//
// The trade-offs (ARCHITECTURE decision log, rows 28, 36 and 38):
// - Within one LLM limit shared with Ask and the chat check (limiter.ts), of which commentary
//   may use at most 70%. A ball comes every 2.5 s, 24 a minute. One call covers 4 or 5 balls
//   (batchSizeFor): at the defaults commentary may make 5 calls a minute, so 5 balls a call;
//   with more calls allowed it still waits for 4 (one call every 10 s), so a day's share lasts
//   longer (since 26 Dec; it was 3). At most 5, so the reply fits in 150 tokens.
// - Balls wait in a queue until there are enough for a call. It holds at most 5: when the limit
//   says no (over budget), the oldest ordinary ball makes room, so big moments (isBigMoment:
//   wickets, fours, sixes, an over's last ball) keep their place.
// - Only while at least one fan of the match is connected: nobody reads a line written for an
//   empty room, and the simulator bowls all day. With nobody watching, the queue is emptied.
// - One call at a time, never in the ball's path: onBall is a simulator listener, registered
//   after the ball broadcast; it starts the call and returns at once, so the tick, the
//   broadcast and the next ball never wait for the LLM.
// - The reply is JSON, one line per ball by its seq. Each line is checked against its own
//   ball's facts only, so it can't use what a later ball of the batch did: every number must
//   be in that ball's facts, every player named must be that ball's bowler or batter, no
//   wicket, four or six the ball didn't have, no predicted winner. A line that fails keeps its
//   ball's template; the other lines of the batch are still used.
// - Fail open, silently: the ball has already been stored and sent with its template line, so
//   a limit reached or a slow (5 s at most), failing or misbehaving LLM costs nothing but the
//   AI lines, and fans are sent nothing else.
// When a line is accepted it replaces the template in the balls row (commentary_source 'ai'),
// and only after that UPDATE (autocommitted) does the "commentary" message go out with the
// ball's seq: fans never see a line the database doesn't have.
import type { Pool } from 'pg';
import { errorLabel } from '../log.js';
import type { Hub } from '../realtime/hub.js';
import type { BallEvent, BallListener } from '../sim/simulator.js';
import { inventsNumbers, playerNamesIn, predictsAWinner, unknownPlayers } from './grounding.js';
import type { LlmLimiter } from './limiter.js';
import { completeInTime, LlmError, type LlmProvider, type LlmRequest } from './provider.js';

// A batch of up to 5 lines takes longer than one line: 5 s at most.
export const COMMENTARY_TIMEOUT_MS = 5000;
// One line for the ball feed.
export const MAX_LINE_CHARS = 200;
// At least 4 balls a call, so the day's calls last longer; at most 5, so 5 lines of up to
// 15 words fit in 150 tokens.
export const MIN_BATCH = 4;
export const MAX_BATCH = 5;
export const COMMENTARY_MAX_TOKENS = 150;
// One log line with the counts (stats) every 100 balls watched.
const REPORT_EVERY = 100;

// The balls worth keeping when the limit can't cover every ball: a wicket, a four or a six off
// the bat, and an over's last ball. overComplete is also true for the ball that ends an innings
// or the match (engine.ts), so those are big moments too.
export function isBigMoment({ ball, overComplete }: BallEvent): boolean {
  return ball.wicket || ball.runs === 4 || ball.runs === 6 || overComplete;
}

// The balls one call covers, so that `callsPerMinute` can give every ball a line with a ball
// every `ballIntervalMs`: 24 balls a minute and 5 calls make 5. Never fewer than MIN_BATCH
// (8 calls would need only 3, but 4 makes them last), never more than MAX_BATCH (below 5 calls
// a minute, not every ball can have a line).
export function batchSizeFor(callsPerMinute: number, ballIntervalMs: number): number {
  const ballsPerMinute = 60_000 / ballIntervalMs;
  const needed = callsPerMinute > 0 ? Math.ceil(ballsPerMinute / callsPerMinute) : MAX_BATCH;
  return Math.min(MAX_BATCH, Math.max(MIN_BATCH, needed));
}

// Does that give every ball a line? (index.ts logs it at start.)
export function coversEveryBall(callsPerMinute: number, ballIntervalMs: number): boolean {
  return callsPerMinute * batchSizeFor(callsPerMinute, ballIntervalMs) * ballIntervalMs >= 60_000;
}

// What commentary has done since the server started (item 3: AI lines against templates).
export interface CommentaryStats {
  // Balls bowled while a fan of the match was watching, and how many got an AI line.
  watched: number;
  aiLines: number;
  calls: number;
  // Calls that failed, timed out or answered without usable JSON.
  failedCalls: number;
  // Lines thrown away by the checks.
  rejectedLines: number;
}

export interface Commentator {
  // The simulator listener: returns at once; the AI lines follow later, or never.
  onBall: BallListener;
  stats(): CommentaryStats;
  // No new calls; cancels the call in progress and waits for it to end. server.close() calls
  // it before closing the pool.
  stop(): Promise<void>;
}

const SYSTEM = `You are a cricket commentator. The user describes one or more balls, each under its seq. Write one short line of live commentary, at most 15 words, for each ball.
Rules:
- Each line uses only the facts of its own ball. Never mention what happens in another ball.
- Never invent players, numbers or events. Use numbers only as that ball's facts write them.
- Never predict who will win.
- Plain text lines: no hashtags, emojis or quotation marks.
Answer with JSON only: an object whose keys are the seqs and whose values are the lines, like {"41": "...", "42": "..."}.`;

// What the LLM is told about one ball: the teams, the ball number, the template line (which
// already gives the total and target at the end of an innings, and the result at the end of
// the match) and the score. Its line is checked against exactly this text.
export function ballFacts(event: BallEvent, teams: [string, string]): string {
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

// The user message: each ball's facts under its seq, in order, a blank line between balls.
function batchPrompt(batch: BallEvent[], teams: [string, string]): string {
  return batch.map((event) => `seq ${event.ball.seq}\n${ballFacts(event, teams)}`).join('\n\n');
}

// The lines of a JSON reply, by seq. Anything but a JSON object is a failed call (BAD_JSON).
// Some models wrap JSON in a ``` fence even when asked not to, so a fence is taken off first.
function linesFrom(reply: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
  } catch {
    parsed = null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new LlmError('BAD_JSON', 'The commentary reply was not a JSON object');
  }
  return parsed as Record<string, unknown>;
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

// Words a line may use only if its own ball had the event: a dot can't be "caught", even if
// the next ball of the batch was.
const WICKET_WORDS =
  /\b(wickets?|caught|lbw|stumped|run out|bowled him|clean bowled|is out|he's out)\b/i;
const FOUR_WORDS = /\bfour\b/i;
const SIX_WORDS = /\b(six|maximum)\b/i;

// The ball had the event, or its own facts use such a word (a match won "by 1 wicket" on a
// single), or the line doesn't mention it.
function mayMention(words: RegExp, happened: boolean, line: string, facts: string): boolean {
  return happened || words.test(facts) || !words.test(line);
}

// Is this line about its own ball only? `facts` is that ball's ballFacts.
export function fitsBall(
  line: string,
  event: BallEvent,
  facts: string,
  teams: [string, string],
): boolean {
  const { ball } = event;
  return (
    line !== '' &&
    !inventsNumbers(line, facts) &&
    unknownPlayers(line, playerNamesIn(facts)).length === 0 &&
    !predictsAWinner(line, teams) &&
    mayMention(WICKET_WORDS, ball.wicket, line, facts) &&
    mayMention(FOUR_WORDS, ball.runs === 4, line, facts) &&
    mayMention(SIX_WORDS, ball.runs === 6, line, facts)
  );
}

function report({ watched, aiLines, calls, failedCalls, rejectedLines }: CommentaryStats): string {
  return `AI commentary so far: ${watched} balls watched, ${aiLines} AI lines, ${watched - aiLines} template lines; ${calls} calls, ${failedCalls} failed, ${rejectedLines} lines rejected`;
}

export function createCommentator({
  pool,
  hub,
  provider,
  limiter,
  ballIntervalMs,
  teams,
  timeoutMs = COMMENTARY_TIMEOUT_MS,
}: {
  pool: Pool;
  hub: Pick<Hub, 'fanCount' | 'broadcast'>;
  provider: LlmProvider | null;
  limiter: LlmLimiter;
  // The simulator's interval: with the limiter's share, how many balls a call covers.
  ballIntervalMs: number;
  // The match's two teams: the batting side's name, and the winner check.
  teams: [string, string];
  timeoutMs?: number;
}): Commentator {
  const batchSize = batchSizeFor(limiter.commentaryPerMinute, ballIntervalMs);
  const cancel = new AbortController();
  const queue: BallEvent[] = [];
  let inFlight: Promise<void> | null = null;
  const stats: CommentaryStats = {
    watched: 0,
    aiLines: 0,
    calls: 0,
    failedCalls: 0,
    rejectedLines: 0,
  };

  // Only over the template line: a ball already given an AI line is never rewritten.
  async function store(event: BallEvent, line: string): Promise<void> {
    const { seq, matchId } = event.ball;
    const { rowCount } = await pool.query(
      `UPDATE balls SET commentary = $3, commentary_source = 'ai'
       WHERE match_id = $1 AND seq = $2 AND commentary_source = 'template'`,
      [matchId, seq, line],
    );
    // No row: retention deleted the ball meanwhile, so there is nothing to send.
    if (rowCount === 1 && !cancel.signal.aborted) {
      stats.aiLines += 1;
      hub.broadcast(matchId, { type: 'commentary', seq, text: line, source: 'ai' });
    }
  }

  async function comment(llm: LlmProvider, batch: BallEvent[]): Promise<void> {
    const request: LlmRequest = {
      system: SYSTEM,
      user: batchPrompt(batch, teams),
      temperature: 0.8,
      maxTokens: COMMENTARY_MAX_TOKENS,
      json: true,
    };
    const lines = linesFrom(await completeInTime(llm, request, timeoutMs, cancel.signal));
    let rejected = 0;
    for (const event of batch) {
      const value = lines[String(event.ball.seq)];
      const line = typeof value === 'string' ? tidy(value) : '';
      if (!fitsBall(line, event, ballFacts(event, teams), teams)) {
        rejected += 1;
        continue;
      }
      await store(event, line);
    }
    if (rejected > 0) {
      stats.rejectedLines += rejected;
      console.warn(
        `AI commentary: ${rejected} of ${batch.length} lines rejected (not grounded in their ball); those balls keep their template`,
      );
    }
  }

  return {
    onBall(event) {
      if (provider === null || cancel.signal.aborted) {
        return;
      }
      if (hub.fanCount(event.ball.matchId) === 0) {
        // Nobody is watching: these balls keep their template lines.
        queue.length = 0;
        return;
      }
      stats.watched += 1;
      if (stats.watched % REPORT_EVERY === 0) {
        console.log(report(stats));
      }
      queue.push(event);
      if (queue.length > MAX_BATCH) {
        // Over budget: the oldest ordinary ball makes room, so big moments keep their place.
        const ordinary = queue.findIndex((queued) => !isBigMoment(queued));
        queue.splice(ordinary === -1 ? 0 : ordinary, 1);
      }
      // In this order, so a call is taken from the limit only when it is really made.
      if (inFlight !== null || queue.length < batchSize || !limiter.take('commentary')) {
        return;
      }
      const batch = queue.splice(0);
      const seqs = `seqs ${batch[0]?.ball.seq} to ${batch.at(-1)?.ball.seq}`;
      stats.calls += 1;
      // Not awaited: the simulator's tick (and the next ball) must not wait for the LLM.
      inFlight = comment(provider, batch)
        .catch((error: unknown) => {
          stats.failedCalls += 1;
          console.error(`AI commentary failed: ${errorLabel(error)}; ${seqs} keep their template`);
        })
        .finally(() => {
          inFlight = null;
        });
    },
    stats: () => ({ ...stats }),
    async stop() {
      cancel.abort();
      await inFlight;
    },
  };
}
