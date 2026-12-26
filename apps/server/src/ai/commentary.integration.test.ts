// AI commentary (T-014, batches since 25 Dec) on the local test database in TEST_DATABASE_URL:
// the real simulator and hub, a fake fan socket that records what it is sent, and a fake LLM.
// The listeners are registered in the server's order: the ball broadcast first, then the
// commentary. Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { createFanConnection, createHub, type FanSocket, type Hub } from '../realtime/hub.js';
import type { Outcome } from '../sim/engine.js';
import { createSimulator, type Simulator } from '../sim/simulator.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { createCommentator, type Commentator } from './commentary.js';
import { backOffOn429, createLlmLimiter, type LlmLimiter } from './limiter.js';
import { LlmError, type LlmProvider, type LlmRequest } from './provider.js';

const testUrl = process.env.TEST_DATABASE_URL;

const dot: Outcome = { kind: 'runs', runs: 0 };
const one: Outcome = { kind: 'runs', runs: 1 };
const four: Outcome = { kind: 'runs', runs: 4 };
const six: Outcome = { kind: 'runs', runs: 6 };
const wicket: Outcome = { kind: 'wicket' };

interface Frame {
  type: string;
  seq?: number;
  text?: string;
  source?: string;
  commentarySource?: string;
}

// The balls of a batch as the LLM is told them: blocks that start with "seq N".
function blocksOf(request: LlmRequest | undefined): { seq: number; lines: string[] }[] {
  return (request?.user ?? '').split('\n\n').map((block) => {
    const [first = '', ...lines] = block.split('\n');
    return { seq: Number(first.replace('seq ', '')), lines };
  });
}

// The line an always-grounded fake writes for a ball: its template line, prefixed.
function echoLine(lines: string[]): string {
  const happened = lines.find((line) => line.startsWith('What happened: '));
  return `What a moment! ${happened?.slice('What happened: '.length) ?? ''}`;
}

// A fake LLM that answers every ball of the batch with echoLine, as JSON by seq. `override`
// replaces the line for one seq.
function echoingLlm(override: Record<number, string> = {}): {
  provider: LlmProvider;
  requests: LlmRequest[];
} {
  const requests: LlmRequest[] = [];
  return {
    requests,
    provider: {
      complete(request) {
        requests.push(request);
        const reply: Record<string, string> = {};
        for (const { seq, lines } of blocksOf(request)) {
          reply[String(seq)] = override[seq] ?? echoLine(lines);
        }
        return Promise.resolve(JSON.stringify(reply));
      },
    },
  };
}

describe.skipIf(testUrl === undefined || testUrl === '')(
  'AI commentary (TEST_DATABASE_URL)',
  () => {
    let pool: Pool;
    let hub: Hub;
    let frames: Frame[];
    let commentator: Commentator | undefined;

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
      pool = createPool(testUrl ?? '');
      await resetTestDatabase(pool);
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
    });

    beforeEach(async () => {
      await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
              ('tiny', 'India', 'Australia', 'live', 1, 0, 1, '{}')`,
      );
      hub = createHub();
      frames = [];
    });

    afterEach(async () => {
      await commentator?.stop();
      commentator = undefined;
      vi.restoreAllMocks();
    });

    // One fan watching the match: every frame it is sent lands in `frames`.
    function watch(matchId: string): void {
      const socket: FanSocket = {
        readyState: WebSocket.OPEN,
        bufferedAmount: 0,
        send: (data) => {
          const frame = JSON.parse(data) as Frame;
          // The viewer count goes out on join; these tests are about the commentary.
          if ((frame as { type?: string }).type !== 'viewers') {
            frames.push(frame);
          }
        },
        ping: () => undefined,
        terminate: () => undefined,
      };
      hub.join(createFanConnection(socket, matchId, null));
    }

    function setUp(
      matchId: string,
      outcomes: Outcome[],
      {
        provider,
        // By default calls to spare: commentary's share is 70 a minute, so a call covers the
        // smallest batch, 4 balls.
        limiter = createLlmLimiter({ perMinute: 100, perDay: 1000 }),
        timeoutMs,
      }: { provider: LlmProvider | null; limiter?: LlmLimiter; timeoutMs?: number },
    ): Simulator {
      const script = [...outcomes];
      const simulator = createSimulator({
        pool,
        matchId,
        intervalMs: 2500,
        chooseOutcome: () => script.shift() ?? dot,
      });
      commentator = createCommentator({
        pool,
        hub,
        provider,
        limiter,
        ballIntervalMs: 2500,
        teams: ['India', 'Australia'],
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
      simulator.onBall((event) => {
        hub.broadcastBall(event.ball);
      });
      simulator.onBall(commentator.onBall);
      return simulator;
    }

    async function ticks(simulator: Simulator, count: number): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        await simulator.tick();
      }
    }

    async function sources(matchId = 'demo'): Promise<string[]> {
      const { rows } = await pool.query<{ commentary_source: string }>(
        'SELECT commentary_source FROM balls WHERE match_id = $1 ORDER BY seq',
        [matchId],
      );
      return rows.map((row) => row.commentary_source);
    }

    // Waits for the call in progress, so a test can check that nothing more happens. It stops
    // the commentator: a call still running is cancelled, and sends nothing.
    async function settle(): Promise<void> {
      await commentator?.stop();
    }

    // The seqs of the AI lines the fan was sent, in seq order.
    function commentarySeqs(): (number | undefined)[] {
      return frames
        .filter((frame) => frame.type === 'commentary')
        .map((frame) => frame.seq)
        .sort((a, b) => (a ?? 0) - (b ?? 0));
    }

    it('one call for a batch of 4: each template line is replaced, stored as "ai" and sent with its seq after the balls', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [four, dot, one, dot], { provider });

      await ticks(simulator, 4);

      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
      expect(requests).toHaveLength(1);
      expect(frames.slice(0, 4)).toMatchObject([
        { type: 'ball', seq: 1, commentarySource: 'template' },
        { type: 'ball', seq: 2, commentarySource: 'template' },
        { type: 'ball', seq: 3, commentarySource: 'template' },
        { type: 'ball', seq: 4, commentarySource: 'template' },
      ]);
      expect(frames[4]).toEqual({
        type: 'commentary',
        seq: 1,
        text: 'What a moment! A. Thornbury to K. Dhanraj, FOUR!',
        source: 'ai',
      });
      expect(await sources()).toEqual(['ai', 'ai', 'ai', 'ai']);
    });

    it('waits for a batch: three balls make no call yet', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [four, six, four], { provider });

      await ticks(simulator, 3);
      await settle();

      expect(requests).toHaveLength(0);
      expect(await sources()).toEqual(['template', 'template', 'template']);
    });

    it("gives the LLM each ball's facts under its seq, asks for JSON and caps the reply at 150 tokens", async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [four, dot, dot, dot], { provider });

      await ticks(simulator, 4);
      await settle();

      const blocks = blocksOf(requests[0]);
      expect(blocks.map((block) => block.seq)).toEqual([1, 2, 3, 4]);
      expect(blocks[0]?.lines).toEqual([
        'Innings 1: India batting, Australia bowling.',
        'Ball 0.1.',
        'What happened: A. Thornbury to K. Dhanraj, FOUR!',
        'Score after the ball: 4/0 after 0.1 overs, run rate 24.',
      ]);
      expect(requests[0]).toMatchObject({ json: true, maxTokens: 150 });
      expect(requests[0]?.system).toMatch(/only the facts of its own ball/i);
      expect(requests[0]?.system).toMatch(/JSON/);
    });

    it('covers every ball while a fan watches: 8 balls, 2 calls, 8 AI lines', async () => {
      watch('tiny');
      const { provider, requests } = echoingLlm();
      // India (1 over): wicket, four, six, then three dots, the last one ending the over and the
      // innings: 10/1. Australia: two sixes pass 10 and end the match.
      const simulator = setUp('tiny', [wicket, four, six, dot, dot, dot, six, six], {
        provider,
      });

      // A batch at a time: in a test the next ball can come before the last call has stored its
      // lines, and then it waits for the next balls (as live, where 2.5 s separate the balls).
      for (const upTo of [4, 8]) {
        await ticks(simulator, 4);
        await vi.waitFor(() => expect(commentarySeqs()).toHaveLength(upTo), { timeout: 3000 });
      }
      await settle();

      expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

      expect(requests.map((request) => blocksOf(request).map((block) => block.seq))).toEqual([
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ]);
      expect(await sources('tiny')).toEqual(Array<string>(8).fill('ai'));
    });

    it('tells the LLM which ball ends the over, even a dot', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      // Eight dots in a 5-over match: the sixth ends the over, not the innings.
      const simulator = setUp('demo', [dot, dot, dot, dot, dot, dot, dot, dot], { provider });

      await ticks(simulator, 4);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
      await ticks(simulator, 4);
      await settle();

      const ends = requests.flatMap((request) =>
        blocksOf(request).map((block) => block.lines.includes('This ball ended over 1.')),
      );
      expect(ends).toEqual([false, false, false, false, false, true, false, false]);
    });

    it('asks only while at least one fan watches the match: balls bowled to nobody are not queued', async () => {
      watch('other'); // a fan of another match does not count
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [four, four, four, four, four, four], { provider });

      await ticks(simulator, 2);
      watch('demo');
      await ticks(simulator, 4);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([3, 4, 5, 6]), { timeout: 3000 });
      await settle();

      expect(requests).toHaveLength(1);
      expect(await sources()).toEqual(['template', 'template', 'ai', 'ai', 'ai', 'ai']);
    });

    it('stops asking when its share of the day is used up (2 of 3): templates only, and fans see nothing else', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp(
        'demo',
        [dot, one, dot, dot, one, dot, dot, one, dot, dot, one, dot],
        { provider, limiter: createLlmLimiter({ perMinute: 100, perDay: 3 }) },
      );

      await ticks(simulator, 4);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
      await ticks(simulator, 8);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]), {
        timeout: 3000,
      });
      await settle();

      expect(requests).toHaveLength(2);
      expect(await sources()).toEqual([
        ...Array<string>(8).fill('ai'),
        ...Array<string>(4).fill('template'),
      ]);
      // Balls 9 to 12 came with their template lines and nothing more: no commentary, no error.
      expect(frames.filter((frame) => frame.type === 'commentary')).toHaveLength(8);
      expect(frames.filter((frame) => frame.type === 'ball')).toHaveLength(12);
    });

    it('over budget, big moments keep their place: at most 5 balls wait, and the oldest ordinary ball makes room', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const logged = [
        vi.spyOn(console, 'warn').mockImplementation(() => undefined),
        vi.spyOn(console, 'error').mockImplementation(() => undefined),
      ];
      let time = Date.now();
      // Commentary may make 1 call a minute (70% of 2, rounded down), so a call covers 5 balls.
      const limiter = createLlmLimiter({ perMinute: 2, perDay: 100, now: () => time });
      // Balls 1 to 5, dots: the minute's call. Then 6 (a dot that ends over 1), 7 (dot),
      // 8 (four), 9 and 10 (dots), 11 (wicket), and after a minute 12 (a dot that ends over 2).
      const simulator = setUp(
        'demo',
        [dot, dot, dot, dot, dot, dot, dot, four, dot, dot, wicket, dot],
        { provider, limiter },
      );

      await ticks(simulator, 5);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5]), { timeout: 3000 });
      // No call left this minute: 6 to 10 wait; 11 pushes out 7, the oldest ordinary ball.
      await ticks(simulator, 6);
      time += 60_000;
      // 12 pushes out 9, and the new minute's call covers what waited.
      await ticks(simulator, 1);
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 3000 });
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5, 6, 8, 10, 11, 12]), {
        timeout: 3000,
      });
      await settle();

      expect(blocksOf(requests[1]).map((block) => block.seq)).toEqual([6, 8, 10, 11, 12]);
      expect(await sources()).toEqual([
        ...Array<string>(6).fill('ai'),
        'template',
        'ai',
        'template',
        'ai',
        'ai',
        'ai',
      ]);
      // Silently: a limit reached is not an error.
      for (const log of logged) {
        expect(log).not.toHaveBeenCalled();
      }
    });

    it('after a 429 asks nothing for 60 s (no retry), then one call covers what waited', async () => {
      watch('demo');
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let time = Date.now();
      const limiter = createLlmLimiter({ perMinute: 100, perDay: 1000, now: () => time });
      const echo = echoingLlm();
      let calls = 0;
      const provider: LlmProvider = {
        complete: (request, signal) => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new LlmError('HTTP_429', 'The LLM answered HTTP 429'))
            : echo.provider.complete(request, signal);
        },
      };
      // As server.ts wires it: the provider every feature uses pauses them all after a 429.
      const simulator = setUp('demo', [four, six, four, six, dot, dot, dot, dot, one], {
        provider: backOffOn429(provider, limiter),
        limiter,
      });

      await ticks(simulator, 4);
      await vi.waitFor(() => expect(errors).toHaveBeenCalled());
      await ticks(simulator, 4);
      time += 60_000;
      await ticks(simulator, 1);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([5, 6, 7, 8, 9]), { timeout: 3000 });
      await settle();

      // The 429 call was not retried, and the balls bowled during the pause waited for the next.
      expect(calls).toBe(2);
      expect(await sources()).toEqual([
        ...Array<string>(4).fill('template'),
        ...Array<string>(5).fill('ai'),
      ]);
      expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
        'LLM rate limit (LlmError HTTP_429): no LLM calls for 60 s',
      ]);
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        'AI commentary failed: LlmError HTTP_429; seqs 1 to 4 keep their template',
      ]);
    });

    // A fake LLM that counts its calls and answers with `reply`.
    function llmReplying(reply: () => Promise<string>): {
      provider: LlmProvider;
      calls: () => number;
    } {
      let calls = 0;
      return {
        provider: {
          complete: () => {
            calls += 1;
            return reply();
          },
        },
        calls: () => calls,
      };
    }

    it.each([
      [
        'fails',
        () => Promise.reject(new LlmError('HTTP_500', 'The LLM answered HTTP 500')),
        'LlmError HTTP_500',
      ],
      ['answers without JSON', () => Promise.resolve('FOUR! What a shot.'), 'LlmError BAD_JSON'],
      ['answers a JSON list', () => Promise.resolve('["What a shot."]'), 'LlmError BAD_JSON'],
    ])(
      'keeps the template lines, and sends nothing, when the LLM %s',
      async (_name, reply, label) => {
        watch('demo');
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { provider, calls } = llmReplying(reply);
        const simulator = setUp('demo', [four, dot, dot, dot], { provider });

        await ticks(simulator, 4);
        await vi.waitFor(() => expect(errors).toHaveBeenCalled());
        await settle();

        expect(calls()).toBe(1);
        expect(frames.map((frame) => frame.type)).toEqual(Array<string>(4).fill('ball'));
        expect(await sources()).toEqual(Array<string>(4).fill('template'));
        expect(String(errors.mock.calls[0]?.[0])).toBe(
          `AI commentary failed: ${label}; seqs 1 to 4 keep their template`,
        );
      },
    );

    it('takes the lines from a JSON reply in a ``` fence', async () => {
      watch('demo');
      const { provider } = llmReplying(() =>
        Promise.resolve(
          '```json\n{"1": "FOUR! Lovely.", "2": "Dot ball.", "3": "Another dot.", "4": "Dot ball again."}\n```',
        ),
      );
      const simulator = setUp('demo', [four, dot, dot, dot], { provider });

      await ticks(simulator, 4);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
    });

    it('keeps the template lines when the LLM does not answer in time', async () => {
      watch('demo');
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { provider, calls } = llmReplying(() => new Promise<string>(() => undefined));
      const simulator = setUp('demo', [four, dot, dot, dot], { provider, timeoutMs: 50 });

      await ticks(simulator, 4);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();

      expect(calls()).toBe(1);
      expect(frames.map((frame) => frame.type)).toEqual(Array<string>(4).fill('ball'));
      expect(await sources()).toEqual(Array<string>(4).fill('template'));
    });

    // Ball 2 is a dot: A. Thornbury to K. Dhanraj, 4/0 after 0.2 overs. Balls 3 and 4 are dots too.
    it.each([
      ['a number its ball does not have', 'India race to 500 runs!'],
      ["the score after a later ball (ball 3's overs)", 'Still 4/0 after 0.3 overs.'],
      ["a player who is not its ball's bowler or batter", 'A. Sathe backs up at the other end.'],
      ['a player who is not in the match', 'V. Halbe takes a stunning catch!'],
      ['a wicket its ball did not have', 'Caught! What a grab.'],
      ['a four its ball did not have', 'Another four!'],
      ['a six its ball did not have', 'That is a maximum!'],
      ['a predicted winner', 'India will win this at a canter.'],
    ])(
      'checks each line against its own ball: %s keeps its template, the others go out',
      async (_name, line) => {
        watch('demo');
        const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { provider, requests } = echoingLlm({ 2: line });
        const simulator = setUp('demo', [four, dot, dot, dot], { provider });

        await ticks(simulator, 4);
        await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 3, 4]), { timeout: 3000 });
        await settle();

        expect(requests).toHaveLength(1);
        expect(await sources()).toEqual(['ai', 'template', 'ai', 'ai']);
        expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
          'AI commentary: 1 of 4 lines rejected (not grounded in their ball); those balls keep their template',
        ]);
      },
    );

    it('never delays the ball, and makes one call at a time: balls bowled meanwhile wait for the next', async () => {
      watch('demo');
      // afterEach cancels the second call, which logs a failure.
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      // Each call waits until the test answers it.
      const answers: ((text: string) => void)[] = [];
      const provider: LlmProvider = {
        complete: () =>
          new Promise<string>((resolve) => {
            answers.push(resolve);
          }),
      };
      const simulator = setUp('demo', [four, dot, dot, dot, dot, dot, dot, dot, one], {
        provider,
      });

      await ticks(simulator, 4);
      // The ticks have returned and the fan has the balls, with their template lines, but the
      // LLM has not answered yet.
      expect(answers).toHaveLength(1);
      expect(frames.map((frame) => frame.type)).toEqual(Array<string>(4).fill('ball'));
      // The next balls don't wait for it either, and start no second call.
      await ticks(simulator, 4);
      expect(frames.map((frame) => frame.type)).toEqual(Array<string>(8).fill('ball'));
      expect(answers).toHaveLength(1);

      answers[0]?.(
        '{"1": "FOUR! Lovely shot.", "2": "Dot ball.", "3": "Another dot.", "4": "Dot ball again."}',
      );
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
      // The next ball finds 5 to 8 waiting with it: one call for 5 to 9 (afterEach cancels it).
      await ticks(simulator, 1);
      expect(answers).toHaveLength(2);
    });

    it('does nothing without an LLM (no LLM_API_KEY): every ball keeps its template', async () => {
      watch('demo');
      // 1 commentary call a minute: still there afterwards, so no ball took it.
      const limiter = createLlmLimiter({ perMinute: 2, perDay: 100 });
      const simulator = setUp('demo', [four, six, four, six, four], { provider: null, limiter });

      await ticks(simulator, 5);
      await settle();

      expect(limiter.take('commentary')).toBe(true);
      expect(await sources()).toEqual(Array<string>(5).fill('template'));
    });

    it('stop() cancels a call in progress, so the server can close at once', async () => {
      watch('demo');
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { provider, calls } = llmReplying(() => new Promise<string>(() => undefined));
      const simulator = setUp('demo', [four, dot, dot, dot], { provider });
      await ticks(simulator, 4);
      expect(calls()).toBe(1);

      const started = Date.now();
      await commentator?.stop();

      // Well under the 5 s timeout: the call was cancelled, not waited out.
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await sources()).toEqual(Array<string>(4).fill('template'));
    });

    it('counts the balls watched, the AI lines, the calls and the failures', async () => {
      watch('demo');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const echo = echoingLlm();
      let calls = 0;
      const provider: LlmProvider = {
        complete: (request, signal) => {
          calls += 1;
          return calls === 2
            ? Promise.reject(new LlmError('HTTP_500', 'The LLM answered HTTP 500'))
            : echo.provider.complete(request, signal);
        },
      };
      const simulator = setUp('demo', [four, dot, dot, dot, one, dot, dot, dot], { provider });

      await ticks(simulator, 4);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4]), { timeout: 3000 });
      await ticks(simulator, 4);
      await vi.waitFor(() => expect(errors).toHaveBeenCalled());
      await settle();

      expect(commentator?.stats()).toEqual({
        watched: 8,
        aiLines: 4,
        calls: 2,
        failedCalls: 1,
        rejectedLines: 0,
      });
    });
  },
);
