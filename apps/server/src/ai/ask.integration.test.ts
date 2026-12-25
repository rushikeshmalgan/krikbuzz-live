// POST /api/matches/:id/ask (API_SPEC [contract], T-015) through the real server (startServer)
// on the local test database in TEST_DATABASE_URL, with a fake LLM or none (no key). What Ask
// answers is tested in ask.test.ts; this file tests the route: auth, validation, the rate
// limit, 404 and the 200 shape.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import { createSimulator } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { AI_FAILED, AI_UNAVAILABLE } from './ask.js';
import { LlmError, type LlmProvider } from './provider.js';

const testUrl = process.env.TEST_DATABASE_URL;

const FAN_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_FAN_ID = '00000000-0000-4000-8000-000000000002';

const UNAUTHORIZED = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };
const RATE_LIMITED = {
  error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
};
const MATCH_NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Match not found' } };
const validationError = (message: string) => ({ error: { code: 'VALIDATION_ERROR', message } });

interface Reply {
  status: number;
  retryAfter: string | null;
  body: unknown;
}

describe.skipIf(testUrl === undefined || testUrl === '')(
  'POST /api/matches/:id/ask (TEST_DATABASE_URL)',
  () => {
    const config = { ...loadConfig(TEST_ENV), databaseUrl: testUrl ?? '', port: 0 };
    const fan = signAccessToken({ id: FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
    const otherFan = signAccessToken({ id: OTHER_FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
    let pool: Pool;
    let server: RunningServer | undefined;

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
      pool = createPool(config.databaseUrl);
      await resetTestDatabase(pool);
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
    });

    beforeEach(async () => {
      await pool.query(
        'TRUNCATE balls, scored_overs, predictions, chat_messages, matches, users CASCADE',
      );
      await pool.query(
        `INSERT INTO users (id, email, name, password_hash, role)
         VALUES ($1, 'fan@example.com', 'Fan', 'unused', 'fan'),
                ($2, 'other@example.com', 'Other', 'unused', 'fan')`,
        [FAN_ID, OTHER_FAN_ID],
      );
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
      );
    });

    afterEach(async () => {
      await server?.close();
      server = undefined;
    });

    // A new server for each test: the rate limiter lives in it.
    async function start(llm: LlmProvider | null = null): Promise<RunningServer> {
      server = await startServer(config, { llm });
      return server;
    }

    async function ask(token: string | undefined, body: unknown, matchId = 'demo'): Promise<Reply> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== undefined) {
        headers.authorization = `Bearer ${token}`;
      }
      const response = await fetch(`http://127.0.0.1:${server?.port}/api/matches/${matchId}/ask`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        body: await response.json(),
      };
    }

    it('answers 200 { answer } from the facts without an LLM (no key)', async () => {
      await start(null);

      const reply = await ask(fan, { question: "What's the score?" });

      expect(reply.status).toBe(200);
      // No ball yet in this match: no score to give, only who bats first.
      expect(reply.body).toEqual({
        answer: 'No ball has been bowled yet in this match. India bat first.',
      });
    });

    it('in a break, says so: the server gives Ask the configured break lengths', async () => {
      // 'tiny' has 1 over an innings: six dots end innings 1, and the innings break begins.
      // (Scripted: a random wide or no-ball would leave the over unfinished.)
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('tiny', 'India', 'Australia', 'live', 1, 0, 1, '{}')`,
      );
      const simulator = createSimulator({
        pool,
        matchId: 'tiny',
        intervalMs: 2500,
        chooseOutcome: () => ({ kind: 'runs', runs: 0 }),
      });
      for (let i = 0; i < 6; i += 1) {
        await simulator.tick();
      }
      server = await startServer(
        { ...config, simulator: { ...config.simulator, inningsBreakMs: 60_000 } },
        { llm: null },
      );

      const reply = await ask(fan, { question: "What's the score?" }, 'tiny');

      expect(reply.status).toBe(200);
      expect((reply.body as { answer: string }).answer).toMatch(
        /^It’s the innings break: innings 2 starts in \d+ seconds\. Australia are 0\/0 after 0\.0 overs\.$/,
      );
    });

    it('answers with the LLM when one is configured', async () => {
      await start({ complete: () => Promise.resolve('India have not faced a ball yet.') });

      const reply = await ask(fan, { question: 'How are India doing?' });

      expect(reply).toMatchObject({
        status: 200,
        body: { answer: 'India have not faced a ball yet.' },
      });
    });

    it('still answers 200, honestly, when the LLM fails', async () => {
      await start({
        complete: () => Promise.reject(new LlmError('HTTP_503', 'The LLM answered HTTP 503')),
      });

      const reply = await ask(fan, { question: 'How are India doing?' });

      expect(reply).toMatchObject({ status: 200, body: { answer: AI_FAILED } });
    });

    // POST /api/matches/demo/chat: the chat check runs before the message is stored (201).
    async function chat(token: string, text: string): Promise<number> {
      const response = await fetch(`http://127.0.0.1:${server?.port}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text }),
      });
      return response.status;
    }

    it('shares one LLM limit across the server (LLM_MAX_PER_MINUTE=1): a chat check takes it, so Ask answers from the facts', async () => {
      let calls = 0;
      server = await startServer(
        { ...config, llmMaxPerMinute: 1 },
        {
          llm: {
            complete: () => {
              calls += 1;
              return Promise.resolve('ALLOW');
            },
          },
        },
      );

      expect(await chat(fan, 'What a game')).toBe(201);
      const reply = await ask(fan, { question: 'How are India doing?' });

      expect(calls).toBe(1);
      expect(reply).toMatchObject({ status: 200, body: { answer: AI_UNAVAILABLE } });
    });

    it('pauses every LLM feature for 60 s after a 429: after Ask gets one, a chat message gets the word list alone', async () => {
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let calls = 0;
      // The first call gets a 429; any later one would block the message.
      await start({
        complete: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new LlmError('HTTP_429', 'The LLM answered HTTP 429'))
            : Promise.resolve('BLOCK');
        },
      });

      const reply = await ask(fan, { question: 'How are India doing?' });
      const chatStatus = await chat(fan, 'What a game');

      expect(reply).toMatchObject({ status: 200, body: { answer: AI_FAILED } });
      expect(chatStatus).toBe(201);
      expect(calls).toBe(1);
      expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
        'LLM rate limit (LlmError HTTP_429): no LLM calls for 60 s',
      ]);
      warnings.mockRestore();
      errors.mockRestore();
    });

    it('answers 401 without a token, whatever the body', async () => {
      await start();

      expect(await ask(undefined, {})).toMatchObject({ status: 401, body: UNAUTHORIZED });
    });

    it.each([
      ['no question', {}, 'question must be a string'],
      ['a number', { question: 5 }, 'question must be a string'],
      ['an empty question', { question: '' }, 'question must be 1–300 characters'],
      ['only spaces', { question: '   ' }, 'question must be 1–300 characters'],
      ['301 characters', { question: 'x'.repeat(301) }, 'question must be 1–300 characters'],
    ])('answers 400 for %s', async (_label, body, message) => {
      await start();

      expect(await ask(fan, body)).toMatchObject({ status: 400, body: validationError(message) });
    });

    it('accepts a question of exactly 300 characters', async () => {
      await start();

      expect((await ask(fan, { question: 'x'.repeat(300) })).status).toBe(200);
    });

    it('answers 404 for a match that does not exist', async () => {
      await start();

      expect(await ask(fan, { question: 'Score?' }, 'nope')).toMatchObject({
        status: 404,
        body: MATCH_NOT_FOUND,
      });
    });

    it('allows 5 questions a minute per user, then 429 with Retry-After; other users are not affected', async () => {
      await start();

      for (let i = 0; i < 5; i += 1) {
        expect((await ask(fan, { question: 'Score?' })).status).toBe(200);
      }
      const sixth = await ask(fan, { question: 'Score?' });

      expect(sixth).toMatchObject({ status: 429, body: RATE_LIMITED });
      expect(Number(sixth.retryAfter)).toBeGreaterThan(0);
      expect((await ask(otherFan, { question: 'Score?' })).status).toBe(200);
    });

    it('does not count a refused body against the 5', async () => {
      await start();

      expect((await ask(fan, { question: '' })).status).toBe(400);
      for (let i = 0; i < 5; i += 1) {
        expect((await ask(fan, { question: 'Score?' })).status).toBe(200);
      }
      expect((await ask(fan, { question: 'Score?' })).status).toBe(429);
    });
  },
);
