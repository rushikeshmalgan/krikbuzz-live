// The brief's required contract, all 11 interfaces: the 10 REST endpoints of its table and the
// WebSocket, each with its method, path, body fields, field types, status codes, the three
// prediction buckets and Bearer auth (docs/API_SPEC.md, the [contract] items). The feature
// tests go deeper; this file pins the shapes the graders' tests rely on, so renaming a path or
// a field, or changing a status code or a type, fails here first.
// Through the real server (startServer) on the local test database in TEST_DATABASE_URL, with
// the seeded admin and demo match, as in production. No LLM (llm: null): no test calls a real
// provider, and every AI feature uses its fallback. Without TEST_DATABASE_URL these tests are
// reported as skipped.
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { signAccessToken } from './auth/tokens.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { seed } from './db/seed.js';
import { startServer, type RunningServer } from './server.js';
import type { Simulator } from './sim/simulator.js';
import { TEST_ENV } from './testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from './testing/test-database.js';

const testUrl = process.env.TEST_DATABASE_URL;

// Field types as API_SPEC documents them. 'integer' is a whole number; 'number' also allows a
// fraction; 'a|b' allows either. expectShape also refuses a field that is missing or extra.
const SCORE = { runs: 'integer', wickets: 'integer', overs: 'string', runRate: 'number|null' };
const BALL = {
  seq: 'integer',
  matchId: 'string',
  cycle: 'integer',
  innings: 'integer',
  over: 'integer',
  ballInOver: 'integer',
  legal: 'boolean',
  runs: 'integer',
  extras: 'integer',
  extraType: 'string|null',
  wicket: 'boolean',
  batter: 'string',
  bowler: 'string',
  score: 'object',
  commentary: 'string|null',
  commentarySource: 'string|null',
  createdAt: 'string',
};
const MATCH = {
  id: 'string',
  teamA: 'string',
  teamB: 'string',
  status: 'string',
  resumesAt: 'string|null',
  cycle: 'integer',
  innings: 'integer',
  battingTeam: 'string',
  score: 'object',
  target: 'integer|null',
  lastSeq: 'integer',
  viewers: 'integer',
};
const USER = { id: 'string', email: 'string', name: 'string', role: 'string' };
const PREDICTION = {
  id: 'string',
  innings: 'integer',
  over: 'integer',
  bucket: 'string',
  points: 'integer|null',
};
const LEADERBOARD_ENTRY = {
  rank: 'integer',
  userId: 'string',
  name: 'string',
  points: 'integer',
  predictions: 'integer',
  exact: 'integer',
  close: 'integer',
};
const CHAT_MESSAGE = { id: 'integer', user: 'object', text: 'string', createdAt: 'string' };
const BUCKETS = ['0-5', '6-10', '11+'];
const MATCH_STATUSES = ['live', 'stopped', 'upcoming', 'innings_break'];

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function expectShape(value: unknown, shape: Record<string, string>): void {
  expect(typeOf(value)).toBe('object');
  const object = value as Record<string, unknown>;
  expect(Object.keys(object).sort()).toEqual(Object.keys(shape).sort());
  for (const [key, allowed] of Object.entries(shape)) {
    const type = typeOf(object[key]);
    // An integer is also a number: runRate 9 is as valid as 9.5.
    const accepted = allowed.split('|').includes(type === 'integer' ? 'number' : type);
    expect(accepted || allowed.split('|').includes(type), `${key} is ${type}`).toBe(true);
  }
}

// An ISO 8601 time in UTC with milliseconds, as Date.toISOString writes it.
function expectIsoTime(value: unknown): void {
  expect(typeof value).toBe('string');
  expect(new Date(value as string).toISOString()).toBe(value);
}

function expectBall(ball: unknown): void {
  expectShape(ball, BALL);
  const { score, createdAt } = ball as { score: unknown; createdAt: unknown };
  expectShape(score, SCORE);
  expectIsoTime(createdAt);
}

function expectMatch(match: unknown): void {
  expectShape(match, MATCH);
  const { score, status } = match as { score: unknown; status: string };
  expectShape(score, SCORE);
  expect(MATCH_STATUSES).toContain(status);
}

// The one error shape (CLAUDE.md "Errors"): { error: { code, message } } and nothing else.
function errorBody(code: string): unknown {
  return { error: { code, message: expect.any(String) as unknown } };
}

interface Reply {
  status: number;
  contentType: string | null;
  retryAfter: string | null;
  body: unknown;
}

interface Frame {
  text: string;
  isBinary: boolean;
  json: { type?: unknown; seq?: unknown; count?: unknown };
}

interface Fan {
  ws: WebSocket;
  frames: Frame[];
  // The close code, or the HTTP status of a refused upgrade.
  closed: Promise<number>;
}

describe.skipIf(testUrl === undefined || testUrl === '')(
  'the required contract (TEST_DATABASE_URL)',
  () => {
    // SIM_ENABLED with a long interval: the server's simulator is wired to the hub as in
    // production, and the tests stop its loop at once and bowl with tick().
    const config = {
      ...loadConfig({ ...TEST_ENV, SIM_ENABLED: 'true', SIM_INTERVAL_MS: '3000' }),
      databaseUrl: testUrl ?? '',
      port: 0,
    };
    const admin = { email: TEST_ENV.ADMIN_EMAIL, password: TEST_ENV.ADMIN_PASSWORD };
    let pool: Pool;
    let server: RunningServer;
    let simulator: Simulator;
    let signups = 0;
    const sockets: WebSocket[] = [];

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
      pool = createPool(config.databaseUrl);
      await resetTestDatabase(pool);
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
    });

    // A new server for every test, so each starts with empty rate-limit windows.
    beforeEach(async () => {
      await pool.query(
        'TRUNCATE balls, scored_overs, predictions, chat_messages, matches, users CASCADE',
      );
      // The admin from ADMIN_EMAIL and ADMIN_PASSWORD, and the demo match, as `npm run seed`.
      await seed(pool, admin);
      server = await startServer(config, { llm: null });
      if (server.simulator === null) {
        throw new Error('expected a simulator with SIM_ENABLED=true');
      }
      simulator = server.simulator;
      await simulator.stop();
    });

    afterEach(async () => {
      for (const ws of sockets.splice(0)) {
        ws.terminate();
      }
      await server.close();
    });

    async function call(
      method: 'GET' | 'POST',
      path: string,
      {
        token,
        authorization,
        body,
      }: { token?: string; authorization?: string; body?: unknown } = {},
    ): Promise<Reply> {
      const headers: Record<string, string> = {};
      if (token !== undefined) headers.authorization = `Bearer ${token}`;
      if (authorization !== undefined) headers.authorization = authorization;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return {
        status: response.status,
        contentType: response.headers.get('content-type'),
        retryAfter: response.headers.get('retry-after'),
        body: text === '' ? null : (JSON.parse(text) as unknown),
      };
    }

    // A new fan through POST /api/auth/signup: the token the brief's tests would get.
    async function signUp(name = 'Fan'): Promise<{ token: string; id: string }> {
      signups += 1;
      const reply = await call('POST', '/api/auth/signup', {
        body: { email: `fan${signups}@example.com`, password: 'correct-horse-battery', name },
      });
      expect(reply.status).toBe(201);
      const { token, user } = reply.body as { token: string; user: { id: string } };
      return { token, id: user.id };
    }

    async function logInAsAdmin(): Promise<string> {
      const reply = await call('POST', '/api/auth/login', { body: admin });
      expect(reply.status).toBe(200);
      return (reply.body as { token: string }).token;
    }

    async function balls(since = 0): Promise<{ seq: number; over: number; legal: boolean }[]> {
      const reply = await call('GET', `/api/matches/demo/balls?since=${since}`);
      return (reply.body as { balls: { seq: number; over: number; legal: boolean }[] }).balls;
    }

    async function bowl(count: number): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        await simulator.tick();
      }
    }

    function watch(query: string, path = '/ws'): Fan {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}?${query}`);
      sockets.push(ws);
      const frames: Frame[] = [];
      ws.on('message', (data, isBinary) => {
        if (!Buffer.isBuffer(data)) {
          throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
        }
        const text = data.toString('utf8');
        frames.push({ text, isBinary, json: JSON.parse(text) as Frame['json'] });
      });
      ws.on('error', () => undefined);
      const closed = new Promise<number>((resolve) => {
        ws.once('close', (code) => resolve(code));
        ws.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
      });
      return { ws, frames, closed };
    }

    const ballFrames = (fan: Fan) => fan.frames.filter((frame) => frame.json.type === 'ball');
    const seqs = (fan: Fan) => ballFrames(fan).map((frame) => frame.json.seq);

    it('1. GET /api/health: 200 and exactly {"status":"ok"}', async () => {
      const reply = await call('GET', '/api/health');

      expect(reply.status).toBe(200);
      expect(reply.contentType).toMatch(/^application\/json/);
      expect(reply.body).toEqual({ status: 'ok' });
    });

    describe('2 and 3. POST /api/auth/signup and /api/auth/login', () => {
      it('signup { email, password, name }: 201 { token, user: { id, email, name, role: "fan" } }', async () => {
        const reply = await call('POST', '/api/auth/signup', {
          body: { email: 'new@example.com', password: 'correct-horse-battery', name: 'New Fan' },
        });

        expect(reply.status).toBe(201);
        expect(reply.contentType).toMatch(/^application\/json/);
        expectShape(reply.body, { token: 'string', user: 'object' });
        const { token, user } = reply.body as { token: string; user: unknown };
        expect(token).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
        expectShape(user, USER);
        expect(user).toMatchObject({ email: 'new@example.com', name: 'New Fan', role: 'fan' });
      });

      it('signup can never make an admin: a "role" in the body is ignored', async () => {
        const reply = await call('POST', '/api/auth/signup', {
          body: {
            email: 'sneaky@example.com',
            password: 'correct-horse-battery',
            name: 'S',
            role: 'admin',
          },
        });

        expect(reply.status).toBe(201);
        expect(reply.body).toMatchObject({ user: { role: 'fan' } });
        const { token } = reply.body as { token: string };
        expect((await call('POST', '/api/matches/demo/simulate', { token })).status).toBe(403);
      });

      it('signup errors: 400 VALIDATION_ERROR (a field missing) and 409 EMAIL_TAKEN', async () => {
        const body = { email: 'taken@example.com', password: 'correct-horse-battery', name: 'T' };
        expect((await call('POST', '/api/auth/signup', { body })).status).toBe(201);

        expect(await call('POST', '/api/auth/signup', { body })).toMatchObject({
          status: 409,
          body: errorBody('EMAIL_TAKEN'),
        });
        for (const missing of ['email', 'password', 'name']) {
          const partial = Object.fromEntries(
            Object.entries(body).filter(([key]) => key !== missing),
          );
          expect(await call('POST', '/api/auth/signup', { body: partial })).toMatchObject({
            status: 400,
            body: errorBody('VALIDATION_ERROR'),
          });
        }
      });

      it('login { email, password }: 200 with the same shape; the seeded admin has role "admin"', async () => {
        await call('POST', '/api/auth/signup', {
          body: { email: 'back@example.com', password: 'correct-horse-battery', name: 'Back' },
        });

        const fan = await call('POST', '/api/auth/login', {
          body: { email: 'back@example.com', password: 'correct-horse-battery' },
        });
        const asAdmin = await call('POST', '/api/auth/login', { body: admin });

        for (const reply of [fan, asAdmin]) {
          expect(reply.status).toBe(200);
          expectShape(reply.body, { token: 'string', user: 'object' });
          expectShape((reply.body as { user: unknown }).user, USER);
        }
        expect(fan.body).toMatchObject({ user: { email: 'back@example.com', role: 'fan' } });
        expect(asAdmin.body).toMatchObject({ user: { email: admin.email, role: 'admin' } });
      });

      it('login errors: 401 INVALID_CREDENTIALS for a wrong password or an unknown email, 400 for a missing field', async () => {
        await signUp();

        for (const body of [
          { email: 'fan1@example.com', password: 'wrong-password' },
          { email: 'nobody@example.com', password: 'correct-horse-battery' },
        ]) {
          expect(await call('POST', '/api/auth/login', { body })).toMatchObject({
            status: 401,
            body: errorBody('INVALID_CREDENTIALS'),
          });
        }
        expect(
          await call('POST', '/api/auth/login', { body: { email: 'fan1@example.com' } }),
        ).toMatchObject({ status: 400, body: errorBody('VALIDATION_ERROR') });
      });
    });

    it('4. GET /api/matches: 200, a bare array of matches with the demo match', async () => {
      await bowl(3);

      const reply = await call('GET', '/api/matches');

      expect(reply.status).toBe(200);
      expect(Array.isArray(reply.body)).toBe(true);
      const matches = reply.body as { id: string }[];
      for (const match of matches) {
        expectMatch(match);
      }
      expect(matches.find((match) => match.id === 'demo')).toMatchObject({
        id: 'demo',
        status: 'live',
        lastSeq: 3,
      });
    });

    describe('5. GET /api/matches/:id/balls?since=<seq>', () => {
      it('200 { balls }: every ball after seq, ascending, in one response', async () => {
        await bowl(8);

        const all = await call('GET', '/api/matches/demo/balls?since=0');
        const after5 = await call('GET', '/api/matches/demo/balls?since=5');
        const none = await call('GET', '/api/matches/demo/balls?since=8');

        expect(all.status).toBe(200);
        expectShape(all.body, { balls: 'array' });
        const list = (all.body as { balls: { seq: number }[] }).balls;
        expect(list.map((ball) => ball.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        for (const ball of list) {
          expectBall(ball);
          expect(ball).toMatchObject({ matchId: 'demo' });
        }
        expect(after5).toMatchObject({ status: 200, body: { balls: list.slice(5) } });
        expect(none).toMatchObject({ status: 200, body: { balls: [] } });
      });

      it('since left out means 0 (every ball)', async () => {
        await bowl(2);

        const reply = await call('GET', '/api/matches/demo/balls');

        expect(reply.status).toBe(200);
        expect((reply.body as { balls: { seq: number }[] }).balls.map((ball) => ball.seq)).toEqual([
          1, 2,
        ]);
      });

      it('errors: 400 VALIDATION_ERROR for a bad since, 404 NOT_FOUND for an unknown match', async () => {
        for (const since of ['-1', 'abc', '1.5']) {
          expect(await call('GET', `/api/matches/demo/balls?since=${since}`)).toMatchObject({
            status: 400,
            body: errorBody('VALIDATION_ERROR'),
          });
        }
        expect(await call('GET', '/api/matches/nope/balls?since=0')).toMatchObject({
          status: 404,
          body: errorBody('NOT_FOUND'),
        });
      });
    });

    describe('6 and 7. POST /api/matches/:id/predictions and GET /api/matches/:id/leaderboard', () => {
      it('accepts exactly the buckets "0-5", "6-10" and "11+": 201 { prediction }', async () => {
        const { token } = await signUp();

        for (const [index, bucket] of BUCKETS.entries()) {
          const reply = await call('POST', '/api/matches/demo/predictions', {
            token,
            body: { innings: 1, over: index + 1, bucket },
          });
          expect(reply.status).toBe(201);
          expectShape(reply.body, { prediction: 'object' });
          const { prediction } = reply.body as { prediction: unknown };
          expectShape(prediction, PREDICTION);
          expect(prediction).toMatchObject({ innings: 1, over: index + 1, bucket, points: null });
        }
      });

      it('400 VALIDATION_ERROR for any other bucket, innings or over', async () => {
        const { token } = await signUp();

        for (const body of [
          { innings: 1, over: 1, bucket: '0-6' },
          { innings: 1, over: 1, bucket: '12+' },
          { innings: 1, over: 1, bucket: '6–10' }, // an en dash, not a hyphen
          { innings: 1, over: 1, bucket: 5 },
          { innings: 3, over: 1, bucket: '0-5' },
          { innings: 1, over: 0, bucket: '0-5' },
          { innings: 1, over: 6, bucket: '0-5' },
          { innings: 1, over: 1 },
        ]) {
          expect(
            await call('POST', '/api/matches/demo/predictions', { token, body }),
          ).toMatchObject({ status: 400, body: errorBody('VALIDATION_ERROR') });
        }
      });

      it('one per fan per over (409 ALREADY_PREDICTED), locked when the over starts (409 OVER_LOCKED), 404 for an unknown match', async () => {
        const first = await signUp('First');
        const late = await signUp('Late');
        const body = { innings: 1, over: 1, bucket: '0-5' };
        expect(
          (await call('POST', '/api/matches/demo/predictions', { token: first.token, body }))
            .status,
        ).toBe(201);

        expect(
          await call('POST', '/api/matches/demo/predictions', {
            token: first.token,
            body: { ...body, bucket: '11+' },
          }),
        ).toMatchObject({ status: 409, body: errorBody('ALREADY_PREDICTED') });
        await bowl(1);
        expect(
          await call('POST', '/api/matches/demo/predictions', { token: late.token, body }),
        ).toMatchObject({ status: 409, body: errorBody('OVER_LOCKED') });
        expect(
          await call('POST', '/api/matches/nope/predictions', { token: late.token, body }),
        ).toMatchObject({ status: 404, body: errorBody('NOT_FOUND') });
      });

      it('scored after the over (10 for the right bucket, 3 for the next one) on the live leaderboard', async () => {
        const fans = await Promise.all(BUCKETS.map((bucket) => signUp(`Picked ${bucket}`)));
        for (const [index, bucket] of BUCKETS.entries()) {
          const reply = await call('POST', '/api/matches/demo/predictions', {
            token: fans[index]?.token,
            body: { innings: 1, over: 1, bucket },
          });
          expect(reply.status).toBe(201);
        }

        // Bowl to the over's sixth legal ball: the over is scored in that ball's transaction.
        let overOne: { over: number; legal: boolean; score?: { runs: number } }[] = [];
        while (overOne.filter((ball) => ball.legal).length < 6) {
          await bowl(1);
          overOne = (await balls()).filter((ball) => ball.over === 1);
        }
        // The first over starts at 0, so the score after its last ball is the over's runs.
        const runs = (overOne.at(-1) as { score: { runs: number } }).score.runs;
        const right = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
        const pointsFor = (index: number) =>
          index === right ? 10 : Math.abs(index - right) === 1 ? 3 : 0;

        const reply = await call('GET', '/api/matches/demo/leaderboard');

        expect(reply.status).toBe(200);
        expectShape(reply.body, { leaderboard: 'array' });
        const leaderboard = (reply.body as { leaderboard: { userId: string }[] }).leaderboard;
        for (const entry of leaderboard) {
          expectShape(entry, LEADERBOARD_ENTRY);
        }
        expect(leaderboard).toHaveLength(3);
        for (const [index, fan] of fans.entries()) {
          expect(leaderboard.find((entry) => entry.userId === fan.id)).toMatchObject({
            name: `Picked ${BUCKETS[index] ?? ''}`,
            points: pointsFor(index),
            predictions: 1,
            exact: pointsFor(index) === 10 ? 1 : 0,
            close: pointsFor(index) === 3 ? 1 : 0,
          });
        }
        expect(leaderboard[0]).toMatchObject({ rank: 1, userId: fans[right]?.id, points: 10 });
      });

      it('leaderboard: 200 { leaderboard: [] } before any over is scored, 404 for an unknown match', async () => {
        expect(await call('GET', '/api/matches/demo/leaderboard')).toMatchObject({
          status: 200,
          body: { leaderboard: [] },
        });
        expect(await call('GET', '/api/matches/nope/leaderboard')).toMatchObject({
          status: 404,
          body: errorBody('NOT_FOUND'),
        });
      });
    });

    describe('8. POST /api/matches/:id/chat', () => {
      it('{ text }: 201 { message }, and every fan of the match gets it as a "chat" message', async () => {
        const { token, id } = await signUp('Chatty');
        const watcher = watch('matchId=demo');
        await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

        const reply = await call('POST', '/api/matches/demo/chat', {
          token,
          body: { text: 'What a shot!' },
        });

        expect(reply.status).toBe(201);
        expectShape(reply.body, { message: 'object' });
        const { message } = reply.body as { message: { createdAt: unknown; user: unknown } };
        expectShape(message, CHAT_MESSAGE);
        expectShape(message.user, { id: 'string', name: 'string' });
        expectIsoTime(message.createdAt);
        expect(message).toMatchObject({ user: { id, name: 'Chatty' }, text: 'What a shot!' });
        await vi.waitFor(() =>
          expect(watcher.frames.map((frame) => frame.json)).toContainEqual({
            type: 'chat',
            ...message,
          }),
        );
      });

      it('AI moderation blocks abuse with HTTP 422 (MESSAGE_BLOCKED)', async () => {
        const { token } = await signUp();

        expect(
          await call('POST', '/api/matches/demo/chat', { token, body: { text: 'you bastard' } }),
        ).toMatchObject({ status: 422, body: errorBody('MESSAGE_BLOCKED') });
      });

      it('5 messages per 10 seconds: the sixth gets 429 RATE_LIMITED with Retry-After', async () => {
        const { token } = await signUp();

        const statuses: number[] = [];
        for (let i = 1; i <= 6; i += 1) {
          const reply = await call('POST', '/api/matches/demo/chat', {
            token,
            body: { text: `message ${i}` },
          });
          statuses.push(reply.status);
          if (i === 6) {
            expect(reply.body).toEqual(errorBody('RATE_LIMITED'));
            expect(Number(reply.retryAfter)).toBeGreaterThanOrEqual(1);
          }
        }

        expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
      });

      it('errors: 400 VALIDATION_ERROR (empty text), 404 NOT_FOUND (unknown match)', async () => {
        const { token } = await signUp();

        expect(
          await call('POST', '/api/matches/demo/chat', { token, body: { text: '   ' } }),
        ).toMatchObject({ status: 400, body: errorBody('VALIDATION_ERROR') });
        expect(
          await call('POST', '/api/matches/nope/chat', { token, body: { text: 'hello' } }),
        ).toMatchObject({ status: 404, body: errorBody('NOT_FOUND') });
      });
    });

    describe('9. POST /api/matches/:id/ask', () => {
      it('{ question }: 200 { answer }, a string from the stored data', async () => {
        const { token } = await signUp();
        await bowl(3);

        const reply = await call('POST', '/api/matches/demo/ask', {
          token,
          body: { question: "What's the score?" },
        });

        expect(reply.status).toBe(200);
        expectShape(reply.body, { answer: 'string' });
        expect((reply.body as { answer: string }).answer).not.toBe('');
      });

      it('errors: 400 (empty question), 404 (unknown match), 429 after 5 questions a minute', async () => {
        const { token } = await signUp();

        expect(
          await call('POST', '/api/matches/demo/ask', { token, body: { question: '  ' } }),
        ).toMatchObject({ status: 400, body: errorBody('VALIDATION_ERROR') });
        expect(
          await call('POST', '/api/matches/nope/ask', { token, body: { question: 'Score?' } }),
        ).toMatchObject({ status: 404, body: errorBody('NOT_FOUND') });
        // The 404 above used one of the 5: four more pass the limit, the next one does not.
        for (let i = 0; i < 4; i += 1) {
          const reply = await call('POST', '/api/matches/demo/ask', {
            token,
            body: { question: "What's the score?" },
          });
          expect(reply.status).toBe(200);
        }
        const limited = await call('POST', '/api/matches/demo/ask', {
          token,
          body: { question: "What's the score?" },
        });
        expect(limited).toMatchObject({ status: 429, body: errorBody('RATE_LIMITED') });
        expect(Number(limited.retryAfter)).toBeGreaterThanOrEqual(1);
      });
    });

    describe('10. POST /api/matches/:id/simulate (admin only)', () => {
      it('401 without a token, 403 FORBIDDEN for a fan, 200 { match } for the admin', async () => {
        const fan = await signUp();
        const adminToken = await logInAsAdmin();

        expect(await call('POST', '/api/matches/demo/simulate')).toMatchObject({
          status: 401,
          body: errorBody('UNAUTHORIZED'),
        });
        expect(
          await call('POST', '/api/matches/demo/simulate', {
            token: fan.token,
            body: { action: 'stop' },
          }),
        ).toMatchObject({ status: 403, body: errorBody('FORBIDDEN') });
        const reply = await call('POST', '/api/matches/demo/simulate', { token: adminToken });

        expect(reply.status).toBe(200);
        expectShape(reply.body, { match: 'object' });
        expectMatch((reply.body as { match: unknown }).match);
        expect(reply.body).toMatchObject({ match: { id: 'demo', status: 'live' } });
      });

      it('stop, start and reset change the match; a fan stop changed nothing', async () => {
        const adminToken = await logInAsAdmin();
        await bowl(2);
        const simulate = (action: string) =>
          call('POST', '/api/matches/demo/simulate', { token: adminToken, body: { action } });

        expect(await simulate('stop')).toMatchObject({
          status: 200,
          body: { match: { status: 'stopped' } },
        });
        expect(await simulate('start')).toMatchObject({
          status: 200,
          body: { match: { status: 'live' } },
        });
        expect(await simulate('reset')).toMatchObject({
          status: 200,
          body: { match: { status: 'live', cycle: 2, lastSeq: 2 } },
        });
        expect(await simulate('pause')).toMatchObject({
          status: 400,
          body: errorBody('VALIDATION_ERROR'),
        });
        expect(
          await call('POST', '/api/matches/nope/simulate', { token: adminToken }),
        ).toMatchObject({ status: 404, body: errorBody('NOT_FOUND') });
      });
    });

    describe('Auth: Bearer token', () => {
      // Each protected endpoint with a body that would succeed, so only the token decides.
      const PROTECTED: { path: string; body: unknown }[] = [
        { path: '/api/matches/demo/predictions', body: { innings: 1, over: 1, bucket: '0-5' } },
        { path: '/api/matches/demo/chat', body: { text: 'hello' } },
        { path: '/api/matches/demo/ask', body: { question: "What's the score?" } },
        { path: '/api/matches/demo/simulate', body: { action: 'start' } },
      ];

      it('"Authorization: Bearer <token>" from signup or login is accepted', async () => {
        const fan = await signUp();
        const adminToken = await logInAsAdmin();

        for (const { path, body } of PROTECTED) {
          const token = path.endsWith('/simulate') ? adminToken : fan.token;
          const reply = await call('POST', path, { authorization: `Bearer ${token}`, body });
          expect([200, 201], `${path}: ${reply.status}`).toContain(reply.status);
        }
      });

      it('every protected endpoint answers 401 UNAUTHORIZED without a valid Bearer token', async () => {
        const fan = await signUp();
        const foreign = signAccessToken(
          { id: fan.id, role: 'admin' },
          'another-secret-another-secret-12',
        );
        const expired = jwt.sign({ role: 'fan' }, TEST_ENV.JWT_SECRET, {
          algorithm: 'HS256',
          subject: fan.id,
          expiresIn: -10,
        });
        const unsigned = jwt.sign({ role: 'admin' }, '', { algorithm: 'none', subject: fan.id });
        const badHeaders: (string | undefined)[] = [
          undefined, // no Authorization header
          fan.token, // the token without "Bearer "
          `Basic ${fan.token}`,
          'Bearer ',
          'Bearer not-a-token',
          `Bearer ${foreign}`, // signed with another secret
          `Bearer ${expired}`,
          `Bearer ${unsigned}`, // "alg": "none"
        ];

        for (const { path, body } of PROTECTED) {
          for (const authorization of badHeaders) {
            const reply = await call('POST', path, { authorization, body });
            expect(reply, `${path} with ${authorization ?? 'no header'}`).toMatchObject({
              status: 401,
              body: { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
            });
          }
        }
        // Nothing was stored by any of those requests.
        const stored = await pool.query<{ n: string }>(
          'SELECT (SELECT count(*) FROM predictions) + (SELECT count(*) FROM chat_messages) AS n',
        );
        expect(Number(stored.rows[0]?.n)).toBe(0);
      });
    });

    it('methods: each path answers only its own method (others get 404 NOT_FOUND)', async () => {
      const wrong: ['GET' | 'POST', string][] = [
        ['POST', '/api/health'],
        ['GET', '/api/auth/signup'],
        ['GET', '/api/auth/login'],
        ['POST', '/api/matches'],
        ['POST', '/api/matches/demo/balls'],
        ['GET', '/api/matches/demo/predictions'],
        ['POST', '/api/matches/demo/leaderboard'],
        ['GET', '/api/matches/demo/ask'],
        ['GET', '/api/matches/demo/simulate'],
      ];

      for (const [method, path] of wrong) {
        expect(await call(method, path), `${method} ${path}`).toMatchObject({
          status: 404,
          body: errorBody('NOT_FOUND'),
        });
      }
    });

    describe('11. WebSocket /ws?matchId=<id>&since=<seq>', () => {
      it('every ball is a JSON text message with "type": "ball" and an increasing integer "seq", as the REST feed has it', async () => {
        const fan = watch('matchId=demo');
        await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

        await bowl(4);
        await vi.waitFor(() => expect(seqs(fan)).toEqual([1, 2, 3, 4]));

        const stored = await balls();
        for (const frame of fan.frames) {
          expect(frame.isBinary).toBe(false);
          expect(typeof frame.json.type).toBe('string');
        }
        for (const [index, frame] of ballFrames(fan).entries()) {
          const { type, sentAt, ...ball } = frame.json as Record<string, unknown>;
          expect(type).toBe('ball');
          expectIsoTime(sentAt);
          expectBall(ball);
          expect(ball).toEqual(stored[index]);
        }
      });

      it('a reconnecting fan sends its last seq and gets every missed ball, in order, before live ones', async () => {
        await bowl(5);
        const first = watch('matchId=demo&since=0');
        await vi.waitFor(() => expect(seqs(first)).toEqual([1, 2, 3, 4, 5]));
        first.ws.close();
        await first.closed;

        await bowl(3); // 6, 7 and 8 happen while the fan is away
        const back = watch('matchId=demo&since=5');
        // A wait for frames, not the brief's <1 s live-update rule (the load test measures that).
        await vi.waitFor(
          () =>
            expect(back.frames.map((frame) => frame.json)).toContainEqual({
              type: 'replay_done',
              count: 3,
            }),
          { timeout: 5000 },
        );
        await bowl(2);

        await vi.waitFor(() => expect(seqs(back)).toEqual([6, 7, 8, 9, 10]));
        const order = back.frames
          .filter((frame) => frame.json.type === 'ball' || frame.json.type === 'replay_done')
          .map((frame) => (frame.json.type === 'ball' ? frame.json.seq : 'replay_done'));
        expect(order).toEqual([6, 7, 8, 'replay_done', 9, 10]);
      });

      it('without since: live balls only, no replay', async () => {
        await bowl(3);
        const fan = watch('matchId=demo');
        await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));

        await bowl(2);

        await vi.waitFor(() => expect(seqs(fan)).toEqual([4, 5]));
        expect(fan.frames.some((frame) => frame.json.type === 'replay_done')).toBe(false);
      });

      it('refuses other paths (HTTP 404), a bad query (close 4000) and an unknown match (close 4004)', async () => {
        expect(await watch('matchId=demo', '/socket').closed).toBe(404);
        expect(await watch('since=0').closed).toBe(4000);
        expect(await watch('matchId=demo&since=-1').closed).toBe(4000);
        expect(await watch('matchId=nope').closed).toBe(4004);
      });
    });
  },
);
