// POST and GET /api/matches/:id/chat and the WebSocket "chat" message, through the real
// server (startServer) on the local test database in TEST_DATABASE_URL. Moderation is a fake
// that blocks any text containing BLOCKME, so these tests don't depend on the word list; the
// last group uses the real chain (word list, then the LLM check) with a fake LLM provider.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { LlmError } from '../ai/provider.js';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import type { Moderator } from './moderation.js';

const testUrl = process.env.TEST_DATABASE_URL;

const FAN_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_FAN_ID = '00000000-0000-4000-8000-000000000002';

const UNAUTHORIZED = { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } };
const BLOCKED = { error: { code: 'MESSAGE_BLOCKED', message: 'Message blocked by moderation' } };
const RATE_LIMITED = {
  error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
};
const MATCH_NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Match not found' } };

interface ChatMessage {
  id: number;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

interface Reply {
  status: number;
  retryAfter: string | null;
  body: unknown;
}

describe.skipIf(testUrl === undefined || testUrl === '')('chat (TEST_DATABASE_URL)', () => {
  const config = { ...loadConfig(TEST_ENV), databaseUrl: testUrl ?? '', port: 0 };
  const fan = signAccessToken({ id: FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
  const otherFan = signAccessToken({ id: OTHER_FAN_ID, role: 'fan' }, TEST_ENV.JWT_SECRET);
  let pool: Pool;
  let server: RunningServer;
  let moderated: string[] = [];
  const sockets: WebSocket[] = [];

  // Blocks any text containing BLOCKME, and records every text it was asked about.
  const moderator: Moderator = {
    moderate(text) {
      moderated.push(text);
      return Promise.resolve(text.includes('BLOCKME') ? 'block' : 'allow');
    },
  };

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
    pool = createPool(config.databaseUrl);
    await resetTestDatabase(pool);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  // A new server for every test: the rate limiter lives in the server, so no test starts
  // with another test's messages still in the window.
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
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
                ('other', 'England', 'New Zealand', 'live', 1, 0, 5, '{}')`,
    );
    moderated = [];
    server = await startServer(config, { moderator });
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      ws.terminate();
    }
    await server.close();
  });

  async function post(token: string | undefined, body: unknown, matchId = 'demo'): Promise<Reply> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token !== undefined) {
      headers.authorization = `Bearer ${token}`;
    }
    const response = await fetch(`http://127.0.0.1:${server.port}/api/matches/${matchId}/chat`, {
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

  async function postMessage(token: string, text: string, matchId = 'demo'): Promise<ChatMessage> {
    const reply = await post(token, { text }, matchId);
    expect(reply.status).toBe(201);
    return (reply.body as { message: ChatMessage }).message;
  }

  async function get(query = '', matchId = 'demo'): Promise<{ status: number; body: unknown }> {
    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/matches/${matchId}/chat${query}`,
    );
    return { status: response.status, body: await response.json() };
  }

  async function storedTexts(): Promise<string[]> {
    const { rows } = await pool.query<{ text: string }>(
      'SELECT text FROM chat_messages ORDER BY id',
    );
    return rows.map((row) => row.text);
  }

  // A fan watching a match: collects every message the server sends to it.
  async function watch(matchId: string): Promise<unknown[]> {
    const received: unknown[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=${matchId}`);
    sockets.push(ws);
    ws.on('message', (data) => {
      if (!Buffer.isBuffer(data)) {
        throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
      }
      const message = JSON.parse(data.toString('utf8')) as { type?: string };
      // The viewer count goes out on join; these tests are about chat.
      if (message.type !== 'viewers') {
        received.push(message);
      }
    });
    await vi.waitFor(() => expect(server.hub.fanCount(matchId)).toBe(1));
    return received;
  }

  describe('POST /api/matches/:id/chat', () => {
    it('stores the message, trimmed, and answers 201 with it', async () => {
      const reply = await post(fan, { text: '  What a shot!  ' });

      expect(reply.status).toBe(201);
      const { message } = reply.body as { message: ChatMessage };
      expect(Object.keys(message)).toEqual(['id', 'user', 'text', 'createdAt']);
      expect(message.user).toEqual({ id: FAN_ID, name: 'Fan' });
      expect(message.text).toBe('What a shot!');
      expect(Number.isInteger(message.id)).toBe(true);
      expect(new Date(message.createdAt).toISOString()).toBe(message.createdAt);

      const { rows } = await pool.query<{ id: string; match_id: string; user_id: string }>(
        'SELECT id, match_id, user_id FROM chat_messages',
      );
      expect(rows).toEqual([{ id: String(message.id), match_id: 'demo', user_id: FAN_ID }]);
      expect(moderated).toEqual(['What a shot!']);
    });

    it('checks the token first: 401 without one, whatever the body', async () => {
      const reply = await post(undefined, { text: '' });

      expect(reply).toEqual({ status: 401, retryAfter: null, body: UNAUTHORIZED });
      expect(moderated).toEqual([]);
    });

    it('checks the body before the rate limit: a refused body (400) does not use up the limit', async () => {
      const refused: Reply[] = [];
      for (let i = 0; i < 6; i += 1) {
        refused.push(await post(fan, { text: '   ' }));
      }
      const statuses: number[] = [];
      for (let i = 1; i <= 6; i += 1) {
        statuses.push((await post(fan, { text: `message ${i}` })).status);
      }

      expect(refused.map((reply) => reply.body)).toEqual(
        Array(6).fill({
          error: { code: 'VALIDATION_ERROR', message: 'text must be 1–280 characters' },
        }),
      );
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    });

    it('refuses a 6th attempt within 10 s with 429 and Retry-After, before moderation; a blocked message still counts', async () => {
      const texts = ['one', 'two', 'BLOCKME three', 'four', 'five', 'BLOCKME six', 'seven'];
      const replies: Reply[] = [];
      for (const text of texts) {
        replies.push(await post(fan, { text }));
      }

      expect(replies.map((reply) => reply.status)).toEqual([201, 201, 422, 201, 201, 429, 429]);
      expect(replies[5]?.body).toEqual(RATE_LIMITED);
      const retryAfter = Number(replies[5]?.retryAfter);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(10);
      // Moderation saw the 5 attempts that got past the limit, never the refused ones.
      expect(moderated).toEqual(['one', 'two', 'BLOCKME three', 'four', 'five']);
      expect(await storedTexts()).toEqual(['one', 'two', 'four', 'five']);
    });

    it('limits each user separately', async () => {
      for (let i = 1; i <= 5; i += 1) {
        await postMessage(fan, `message ${i}`);
      }

      expect((await post(fan, { text: 'one too many' })).status).toBe(429);
      expect((await post(otherFan, { text: 'my first' })).status).toBe(201);
    });

    it('blocks abuse with 422 MESSAGE_BLOCKED: not stored and not broadcast', async () => {
      const received = await watch('demo');

      expect(await post(fan, { text: 'BLOCKME please' })).toEqual({
        status: 422,
        retryAfter: null,
        body: BLOCKED,
      });
      const clean = await postMessage(fan, 'a clean one');

      // Messages arrive in the order they were sent: the blocked one would have come first.
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received).toEqual([{ type: 'chat', ...clean }]);
      expect(await storedTexts()).toEqual(['a clean one']);
    });

    it('answers 404 for an unknown match and stores nothing', async () => {
      expect(await post(fan, { text: 'hello?' }, 'nope')).toEqual({
        status: 404,
        retryAfter: null,
        body: MATCH_NOT_FOUND,
      });
      expect(await storedTexts()).toEqual([]);
    });

    it('answers 401 for a valid token whose user no longer exists, and stores nothing', async () => {
      await pool.query('DELETE FROM users WHERE id = $1', [OTHER_FAN_ID]);

      expect(await post(otherFan, { text: 'hello' })).toEqual({
        status: 401,
        retryAfter: null,
        body: UNAUTHORIZED,
      });
      expect(await storedTexts()).toEqual([]);
    });
  });

  describe('the WebSocket "chat" message', () => {
    it('goes to the fans of that match only, exactly as POST returned it', async () => {
      const demoFan = await watch('demo');
      const otherMatchFan = await watch('other');

      const message = await postMessage(fan, 'What a shot!');
      const elsewhere = await postMessage(otherFan, 'Meanwhile in the other match', 'other');

      await vi.waitFor(() => expect(demoFan).toHaveLength(1));
      await vi.waitFor(() => expect(otherMatchFan).toHaveLength(1));
      expect(demoFan).toEqual([{ type: 'chat', ...message }]);
      expect(otherMatchFan).toEqual([{ type: 'chat', ...elsewhere }]);
    });
  });

  describe('GET /api/matches/:id/chat', () => {
    // 55 messages for "demo", one second apart, plus one for the other match.
    async function insertHistory(): Promise<void> {
      await pool.query(
        `INSERT INTO chat_messages (match_id, user_id, text, created_at)
         SELECT 'demo', $1, 'message ' || n, now() - (56 - n) * interval '1 second'
         FROM generate_series(1, 55) AS n`,
        [FAN_ID],
      );
      await pool.query(
        `INSERT INTO chat_messages (match_id, user_id, text) VALUES ('other', $1, 'elsewhere')`,
        [FAN_ID],
      );
    }

    function texts(body: unknown): string[] {
      return (body as { messages: ChatMessage[] }).messages.map((message) => message.text);
    }

    it('returns the 50 most recent messages of the match, newest last, with no sign-in', async () => {
      await insertHistory();

      const reply = await get();

      expect(reply.status).toBe(200);
      const expected = Array.from({ length: 50 }, (_, i) => `message ${i + 6}`);
      expect(texts(reply.body)).toEqual(expected);
    });

    it('takes ?limit', async () => {
      await insertHistory();

      expect(texts((await get('?limit=3')).body)).toEqual([
        'message 53',
        'message 54',
        'message 55',
      ]);
    });

    it('returns the same objects as POST and the WebSocket', async () => {
      const first = await postMessage(fan, 'first');
      const second = await postMessage(otherFan, 'second');

      expect(await get()).toEqual({ status: 200, body: { messages: [first, second] } });
    });

    it('returns an empty list for a match with no messages', async () => {
      expect(await get()).toEqual({ status: 200, body: { messages: [] } });
    });

    it.each(['?limit=0', '?limit=101', '?limit=abc', '?limit=1&limit=2'])(
      'answers 400 for %s',
      async (query) => {
        expect(await get(query)).toEqual({
          status: 400,
          body: {
            error: { code: 'VALIDATION_ERROR', message: 'limit must be an integer from 1 to 100' },
          },
        });
      },
    );

    it('answers 404 for an unknown match', async () => {
      expect(await get('', 'nope')).toEqual({ status: 404, body: MATCH_NOT_FOUND });
    });
  });

  // As server.ts builds it in production: no fake moderator, but a fake LLM provider (the one
  // AI commentary and Ask would use too). The word list runs first, then the LLM check.
  describe('the LLM check, as server.ts wires it', () => {
    async function serveWithLlm(answer: (text: string) => Promise<string>): Promise<string[]> {
      const asked: string[] = [];
      await server.close();
      // afterEach closes this one.
      server = await startServer(config, {
        llm: {
          complete(request) {
            asked.push(request.user);
            return answer(request.user);
          },
        },
      });
      return asked;
    }

    it('blocks what the LLM calls abuse after the word list passed it: 422, not stored, not sent', async () => {
      const asked = await serveWithLlm((text) =>
        Promise.resolve(text.includes('find you') ? 'BLOCK' : 'ALLOW'),
      );
      const demoFan = await watch('demo');

      const blocked = await post(fan, { text: 'I know where you live and I will find you' });
      const allowed = await postMessage(fan, 'What a catch!');

      expect(blocked).toEqual({ status: 422, retryAfter: null, body: BLOCKED });
      expect(await storedTexts()).toEqual(['What a catch!']);
      await vi.waitFor(() => expect(demoFan).toHaveLength(1));
      expect(demoFan).toEqual([{ type: 'chat', ...allowed }]);
      expect(asked).toEqual(['I know where you live and I will find you', 'What a catch!']);
    });

    it('never asks the LLM about a word-list word', async () => {
      const asked = await serveWithLlm(() => Promise.resolve('ALLOW'));

      expect((await post(fan, { text: 'you bastard' })).status).toBe(422);
      expect(asked).toEqual([]);
      expect(await storedTexts()).toEqual([]);
    });

    it('lets the word list decide when the LLM answers something else or fails: stored and sent', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const answers = [
        () => Promise.resolve('Sure, that looks fine to me.'),
        () => Promise.reject(new LlmError('HTTP_503', 'The LLM answered HTTP 503')),
      ];
      await serveWithLlm(() => (answers.shift() ?? (() => Promise.resolve('ALLOW')))());
      const demoFan = await watch('demo');

      const first = await postMessage(fan, 'Bring on the spinners');
      const second = await postMessage(fan, 'Six more needed');

      expect(await storedTexts()).toEqual(['Bring on the spinners', 'Six more needed']);
      await vi.waitFor(() => expect(demoFan).toHaveLength(2));
      expect(demoFan).toEqual([
        { type: 'chat', ...first },
        { type: 'chat', ...second },
      ]);
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        'Moderation fell back to the word list: LlmError MALFORMED',
        'Moderation fell back to the word list: LlmError HTTP_503',
      ]);
      errors.mockRestore();
    });
  });
});
