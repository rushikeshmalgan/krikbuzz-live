// AI commentary (T-014) on the local test database in TEST_DATABASE_URL: the real simulator
// and hub, a fake fan socket that records what it is sent, and a fake LLM. The listeners are
// registered in the server's order: the ball broadcast first, then the commentary.
// Without TEST_DATABASE_URL these tests are reported as skipped.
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

// A fake LLM that answers with the ball's template line, prefixed: always grounded.
function echoingLlm(): { provider: LlmProvider; requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return {
    requests,
    provider: {
      complete(request) {
        requests.push(request);
        const happened = request.user
          .split('\n')
          .find((line) => line.startsWith('What happened: '))
          ?.slice('What happened: '.length);
        return Promise.resolve(`What a moment! ${happened ?? ''}`);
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
        // By default enough calls for every ball: commentary's share is 70 a minute, and a
        // ball every 2.5 s is 24.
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

    async function stored(
      matchId = 'demo',
    ): Promise<{ seq: number; commentary: string; source: string }[]> {
      const { rows } = await pool.query<{
        seq: string;
        commentary: string;
        commentary_source: string;
      }>('SELECT seq, commentary, commentary_source FROM balls WHERE match_id = $1 ORDER BY seq', [
        matchId,
      ]);
      return rows.map((row) => ({
        seq: Number(row.seq),
        commentary: row.commentary,
        source: row.commentary_source,
      }));
    }

    // Waits for every call in progress, so a test can check that nothing more happens. It
    // stops the commentator: a call still running is cancelled, and sends nothing.
    async function settle(): Promise<void> {
      await commentator?.stop();
    }

    // The seqs of the AI lines the fan was sent, in seq order (the calls can finish in any
    // order: each one may wait for a database connection).
    function commentarySeqs(): (number | undefined)[] {
      return frames
        .filter((frame) => frame.type === 'commentary')
        .map((frame) => frame.seq)
        .sort((a, b) => (a ?? 0) - (b ?? 0));
    }

    it('replaces the template line with the AI line, stores it as "ai" and sends it with the ball seq', async () => {
      watch('demo');
      const { provider } = echoingLlm();
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();

      const text = 'What a moment! A. Thornbury to K. Dhanraj, FOUR!';
      await vi.waitFor(() => expect(frames).toHaveLength(2));
      expect(frames[0]).toMatchObject({ type: 'ball', seq: 1, commentarySource: 'template' });
      expect(frames[1]).toEqual({ type: 'commentary', seq: 1, text, source: 'ai' });
      expect(await stored()).toEqual([{ seq: 1, commentary: text, source: 'ai' }]);
    });

    it('gives the LLM the ball facts: the template line, the score and the teams', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();
      await settle();

      expect(requests[0]?.user.split('\n')).toEqual([
        'Innings 1: India batting, Australia bowling.',
        'Ball 0.1.',
        'What happened: A. Thornbury to K. Dhanraj, FOUR!',
        'Score after the ball: 4/0 after 0.1 overs, run rate 24.',
      ]);
      expect(requests[0]?.system).toMatch(/one short line/i);
    });

    it('asks for every ball while a fan watches, not only the big moments', async () => {
      watch('tiny');
      const { provider, requests } = echoingLlm();
      // India (1 over): wicket, four, six, then three dots, the last one ending the over and the
      // innings: 10/1. Australia: six, four, then a single passes 10 and ends the match.
      const simulator = setUp('tiny', [wicket, four, six, dot, dot, dot, six, four, one], {
        provider,
      });

      await ticks(simulator, 9);
      // Each AI line goes out with its ball's seq once its row is updated. Wait for them before
      // settle(): stop() cancels, and a line stored after it is not sent.
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]), {
        timeout: 3000,
      });
      await settle();

      expect(requests).toHaveLength(9);
      expect((await stored('tiny')).map((row) => row.source)).toEqual(Array<string>(9).fill('ai'));
    });

    it('asks for an ordinary ball too: a dot and a single get AI lines', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [dot, one], { provider });

      await ticks(simulator, 2);
      await settle();

      expect(requests).toHaveLength(2);
      expect((await stored()).map((row) => row.source)).toEqual(['ai', 'ai']);
    });

    it('tells the LLM which ball ends the over, even a dot', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      // Six dots in a 5-over match: the sixth ends the over, not the innings.
      const simulator = setUp('demo', [dot, dot, dot, dot, dot, dot], { provider });

      await ticks(simulator, 6);
      await settle();

      expect(requests).toHaveLength(6);
      expect(requests.map((request) => request.user.includes('This ball ended over 1.'))).toEqual([
        false,
        false,
        false,
        false,
        false,
        true,
      ]);
    });

    it('asks only while at least one fan is watching the match', async () => {
      watch('other'); // a fan of another match does not count
      const { provider, requests } = echoingLlm();
      // Commentary may make 1 call a minute (70% of 2, rounded down): if the first ball took it,
      // the second would get none.
      const limiter = createLlmLimiter({ perMinute: 2, perDay: 100 });
      const simulator = setUp('demo', [four, four], { provider, limiter });

      await simulator.tick();
      watch('demo');
      await simulator.tick();
      await settle();

      // The first ball had nobody watching: no call, nothing taken from the limit.
      expect(requests).toHaveLength(1);
      expect((await stored()).map((row) => row.source)).toEqual(['template', 'ai']);
    });

    it('stops asking when its share of the day is used up (2 of 3): templates only, and fans see nothing else', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [dot, one, dot], {
        provider,
        limiter: createLlmLimiter({ perMinute: 100, perDay: 3 }),
      });

      await ticks(simulator, 3);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2]), { timeout: 3000 });
      await settle();

      expect(requests).toHaveLength(2);
      expect((await stored()).map((row) => row.source)).toEqual(['ai', 'ai', 'template']);
      // The third ball came with its template line and nothing more: no commentary, no error.
      expect(frames.map((frame) => frame.type).sort()).toEqual([
        'ball',
        'ball',
        'ball',
        'commentary',
        'commentary',
      ]);
    });

    it("when its share can't cover every ball (14 calls a minute for 24 balls), asks only about big moments; other balls keep their template, silently", async () => {
      watch('tiny');
      const { provider, requests } = echoingLlm();
      const logged = [
        vi.spyOn(console, 'warn').mockImplementation(() => undefined),
        vi.spyOn(console, 'error').mockImplementation(() => undefined),
      ];
      // As above: 1, wicket; 2, four; 3, six; 4 and 5, dots; 6, a dot that ends the over and the
      // innings; 7, six; 8, four; 9, the single that ends the match.
      const simulator = setUp('tiny', [wicket, four, six, dot, dot, dot, six, four, one], {
        provider,
        limiter: createLlmLimiter({ perMinute: 20, perDay: 1000 }),
      });

      await ticks(simulator, 9);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 6, 7, 8, 9]), {
        timeout: 3000,
      });
      await settle();

      expect(requests).toHaveLength(7);
      expect((await stored('tiny')).map((row) => row.source)).toEqual([
        'ai',
        'ai',
        'ai',
        'template',
        'template',
        'ai',
        'ai',
        'ai',
        'ai',
      ]);
      for (const log of logged) {
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
      }
    });

    it('never spends a call on an ordinary ball that a big moment then needs: with 1 a minute, a dot and then a four, the four gets it', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const simulator = setUp('demo', [dot, four], {
        provider,
        limiter: createLlmLimiter({ perMinute: 2, perDay: 100 }),
      });

      await ticks(simulator, 2);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([2]), { timeout: 3000 });
      await settle();

      expect(requests).toHaveLength(1);
      expect((await stored()).map((row) => row.source)).toEqual(['template', 'ai']);
    });

    it('makes at most its share of the minute (5 of 8), however many big moments; the rest keep their template, silently', async () => {
      watch('demo');
      const { provider, requests } = echoingLlm();
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const simulator = setUp('demo', [four, four, four, four, four, four, four], {
        provider,
        limiter: createLlmLimiter({ perMinute: 8, perDay: 100 }),
      });

      await ticks(simulator, 7);
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([1, 2, 3, 4, 5]), { timeout: 3000 });
      await settle();

      expect(requests).toHaveLength(5);
      expect((await stored()).map((row) => row.source)).toEqual([
        'ai',
        'ai',
        'ai',
        'ai',
        'ai',
        'template',
        'template',
      ]);
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it('after a 429 asks nothing for 60 s (templates meanwhile, no retry), then asks again', async () => {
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
      const simulator = setUp('demo', [four, six, four], {
        provider: backOffOn429(provider, limiter),
        limiter,
      });

      await simulator.tick();
      await vi.waitFor(() => expect(errors).toHaveBeenCalled());
      await simulator.tick();
      time += 60_000;
      await simulator.tick();
      await vi.waitFor(() => expect(commentarySeqs()).toEqual([3]), { timeout: 3000 });
      await settle();

      // The 429 call was not retried, and the six bowled during the pause asked nothing.
      expect(calls).toBe(2);
      expect((await stored()).map((row) => row.source)).toEqual(['template', 'template', 'ai']);
      expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
        'LLM rate limit (LlmError HTTP_429): no LLM calls for 60 s',
      ]);
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        'AI commentary failed: LlmError HTTP_429; seq 1 keeps its template',
      ]);
      warnings.mockRestore();
      errors.mockRestore();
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

    it('keeps the template line, and sends nothing, when the LLM fails', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() =>
        Promise.reject(new LlmError('HTTP_500', 'The LLM answered HTTP 500')),
      );
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();
      await settle();

      expect(calls()).toBe(1);
      expect(frames.map((frame) => frame.type)).toEqual(['ball']);
      expect((await stored())[0]?.source).toBe('template');
    });

    it('keeps the template line when the LLM does not answer in time', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() => new Promise<string>(() => undefined));
      const simulator = setUp('demo', [four], { provider, timeoutMs: 50 });

      await simulator.tick();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();

      expect(calls()).toBe(1);
      expect(frames.map((frame) => frame.type)).toEqual(['ball']);
      expect((await stored())[0]?.source).toBe('template');
    });

    it('rejects an AI line with a number the ball facts do not have', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() => Promise.resolve('India race to 500 runs!'));
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();
      await settle();

      expect(calls()).toBe(1);
      expect(frames.map((frame) => frame.type)).toEqual(['ball']);
      expect((await stored())[0]?.source).toBe('template');
    });

    it('rejects an AI line that names a player who is not in the match', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() =>
        Promise.resolve('V. Halbe takes a stunning catch!'),
      );
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();
      await settle();

      expect(calls()).toBe(1);
      expect((await stored())[0]?.source).toBe('template');
    });

    it('rejects an AI line that predicts the winner', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() =>
        Promise.resolve('FOUR! India will win this at a canter.'),
      );
      const simulator = setUp('demo', [four], { provider });

      await simulator.tick();
      await settle();

      expect(calls()).toBe(1);
      expect((await stored())[0]?.source).toBe('template');
    });

    it('never delays the ball: the ball is sent and the next one bowled while the LLM is still thinking', async () => {
      watch('demo');
      // Every ball is asked about; each call waits until the test answers it.
      const answers: ((text: string) => void)[] = [];
      const provider: LlmProvider = {
        complete: () =>
          new Promise<string>((resolve) => {
            answers.push(resolve);
          }),
      };
      const simulator = setUp('demo', [four, dot], { provider });

      const event = await simulator.tick();

      // The tick has returned and the fan has the ball, with its template line, but the LLM
      // has not answered yet.
      expect(answers).toHaveLength(1);
      expect(event?.ball.commentarySource).toBe('template');
      expect(frames.map((frame) => frame.type)).toEqual(['ball']);
      // The next ball does not wait for it either.
      await simulator.tick();
      expect(frames.map((frame) => frame.type)).toEqual(['ball', 'ball']);

      // The four's call (ball 1); the dot's call is still waiting, and afterEach cancels it.
      answers[0]?.('A. Thornbury to K. Dhanraj, FOUR! Lovely shot.');
      await vi.waitFor(
        () => expect(frames.map((frame) => frame.type)).toEqual(['ball', 'ball', 'commentary']),
        { timeout: 3000 },
      );
      expect(frames[2]).toMatchObject({ seq: 1, source: 'ai' });
    });

    it('does nothing without an LLM (no LLM_API_KEY): every ball keeps its template', async () => {
      watch('demo');
      // 1 commentary call a minute: still there afterwards, so neither ball took it.
      const limiter = createLlmLimiter({ perMinute: 2, perDay: 100 });
      const simulator = setUp('demo', [four, six], { provider: null, limiter });

      await ticks(simulator, 2);
      await settle();

      expect(limiter.take('commentary')).toBe(true);
      expect((await stored()).map((row) => row.source)).toEqual(['template', 'template']);
    });

    it('stop() cancels a call in progress, so the server can close at once', async () => {
      watch('demo');
      const { provider, calls } = llmReplying(() => new Promise<string>(() => undefined));
      const simulator = setUp('demo', [four], { provider });
      await simulator.tick();
      expect(calls()).toBe(1);

      const started = Date.now();
      await commentator?.stop();

      // Well under the 3 s timeout: the call was cancelled, not waited out.
      expect(Date.now() - started).toBeLessThan(1000);
      expect((await stored())[0]?.source).toBe('template');
    });
  },
);
