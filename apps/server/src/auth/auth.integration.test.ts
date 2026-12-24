// Signup and login against the local test database in TEST_DATABASE_URL.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import bcrypt from 'bcrypt';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { seed } from '../db/seed.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { verifyAccessToken } from './tokens.js';
import { createFan } from './users.js';

const testUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(testUrl === undefined || testUrl === '')('auth routes (TEST_DATABASE_URL)', () => {
  const config = { ...loadConfig(TEST_ENV), databaseUrl: testUrl ?? '', port: 0 };
  let pool: Pool;
  let server: RunningServer;
  let clientNumber = 0;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
    pool = createPool(config.databaseUrl);
    await resetTestDatabase(pool);
    await runMigrations(pool);
    server = await startServer(config);
  });

  afterAll(async () => {
    await server?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE predictions, chat_messages, users CASCADE');
    // A new client IP per test keeps the per-IP auth limit out of these tests.
    clientNumber += 1;
  });

  interface AuthBody {
    token?: string;
    user?: { id: string; email: string; name: string; role: string };
    error?: { code: string; message: string };
  }

  async function post(
    path: string,
    body: unknown,
  ): Promise<{ status: number; text: string; body: AuthBody }> {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${clientNumber}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as AuthBody };
  }

  const asha = { email: 'asha@example.com', password: 'correct-horse', name: 'Asha' };

  describe('POST /api/auth/signup', () => {
    it('answers 201 with { token, user } and never returns the password or its hash', async () => {
      const result = await post('/api/auth/signup', asha);

      expect(result.status).toBe(201);
      expect(Object.keys(result.body).sort()).toEqual(['token', 'user']);
      const id = result.body.user?.id;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(result.body.user).toEqual({
        id,
        email: 'asha@example.com',
        name: 'Asha',
        role: 'fan',
      });
      expect(result.text).not.toContain(asha.password);
      expect(result.text).not.toContain('$2b$');
    });

    it('stores a bcrypt hash (cost 10), not the password', async () => {
      await post('/api/auth/signup', asha);

      const { rows } = await pool.query<{ password_hash: string }>(
        'SELECT password_hash FROM users',
      );
      expect(rows[0]?.password_hash).toMatch(/^\$2b\$10\$/);
    });

    it('returns a token that identifies the new user as a fan', async () => {
      const result = await post('/api/auth/signup', asha);

      expect(verifyAccessToken(result.body.token ?? '', config.jwtSecret)).toEqual({
        id: result.body.user?.id,
        role: 'fan',
      });
    });

    it('ignores a "role" in the body: signup can never create an admin', async () => {
      const result = await post('/api/auth/signup', { ...asha, role: 'admin' });

      expect(result.status).toBe(201);
      expect(result.body.user?.role).toBe('fan');
    });

    it('trims spaces around the email and the name', async () => {
      const result = await post('/api/auth/signup', {
        ...asha,
        email: '  asha@example.com ',
        name: '  Asha  ',
      });

      expect(result.body.user).toMatchObject({ email: 'asha@example.com', name: 'Asha' });
    });

    it('answers 409 EMAIL_TAKEN for an email that exists, ignoring case', async () => {
      await post('/api/auth/signup', asha);

      const again = await post('/api/auth/signup', { ...asha, email: 'ASHA@Example.com' });

      expect(again.status).toBe(409);
      expect(again.body).toEqual({
        error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' },
      });
    });

    it('lets exactly one of two simultaneous signups with the same email succeed', async () => {
      const results = await Promise.all([
        post('/api/auth/signup', asha),
        post('/api/auth/signup', asha),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    });

    it('answers 422 NAME_BLOCKED for a name with a blocked word, and stores nothing', async () => {
      const result = await post('/api/auth/signup', { ...asha, name: 'Big Asshole' });

      expect(result.status).toBe(422);
      expect(result.body.error?.code).toBe('NAME_BLOCKED');
      const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
      expect(rows[0]?.n).toBe(0);
    });

    it('accepts names in any script, with accents and emoji: the word list knows only its words', async () => {
      const names = ['José Ñúñez', 'राहुल शर्मा', '李雷', 'Ахмед', '🏏 Cricket Fan', 'Dickson Assam'];
      for (const [i, name] of names.entries()) {
        const result = await post('/api/auth/signup', {
          ...asha,
          email: `fan${i}@example.com`,
          name,
        });

        expect([result.status, result.body.user?.name]).toEqual([201, name]);
      }
    });

    // The API never shows anyone else's email field; a fan may still choose to be called by one.
    it('accepts a name shaped like an email', async () => {
      const result = await post('/api/auth/signup', { ...asha, name: 'asha@example.com' });

      expect(result.status).toBe(201);
      expect(result.body.user?.name).toBe('asha@example.com');
    });
  });

  describe('POST /api/auth/login', () => {
    it('still logs in a fan whose name the word list now refuses (stored before the check)', async () => {
      await createFan(pool, {
        email: 'old@example.com',
        password: 'correct-horse',
        name: 'Big Asshole',
      });

      const result = await post('/api/auth/login', {
        email: 'old@example.com',
        password: 'correct-horse',
      });

      expect(result.status).toBe(200);
      expect(result.body.user?.name).toBe('Big Asshole');
    });

    it('logs in a user whose hash was made at cost 12 (e.g. the admin seeded earlier)', async () => {
      const oldHash = await bcrypt.hash(asha.password, 12);
      await pool.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'fan')`,
        [asha.email, asha.name, oldHash],
      );

      const result = await post('/api/auth/login', { email: asha.email, password: asha.password });

      expect(result.status).toBe(200);
      expect(result.body.user?.email).toBe(asha.email);
    });

    it('answers 200 with the same shape as signup', async () => {
      const signup = await post('/api/auth/signup', asha);

      const login = await post('/api/auth/login', { email: asha.email, password: asha.password });

      expect(login.status).toBe(200);
      expect(Object.keys(login.body).sort()).toEqual(['token', 'user']);
      expect(login.body.user).toEqual(signup.body.user);
      expect(verifyAccessToken(login.body.token ?? '', config.jwtSecret)).toEqual({
        id: signup.body.user?.id,
        role: 'fan',
      });
    });

    it('accepts the email in any case', async () => {
      await post('/api/auth/signup', asha);

      const login = await post('/api/auth/login', {
        email: 'Asha@EXAMPLE.com',
        password: asha.password,
      });

      expect(login.status).toBe(200);
    });

    it('gives the same 401 INVALID_CREDENTIALS for a wrong password and an unknown email', async () => {
      await post('/api/auth/signup', asha);

      const wrongPassword = await post('/api/auth/login', {
        email: asha.email,
        password: 'wrong-password',
      });
      const unknownEmail = await post('/api/auth/login', {
        email: 'nobody@example.com',
        password: asha.password,
      });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body).toEqual({
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
      });
      expect(unknownEmail.text).toBe(wrongPassword.text);
    });

    it('logs the seeded admin in with an admin token', async () => {
      await seed(pool, { email: 'admin@example.com', password: 'admin-password' });

      const login = await post('/api/auth/login', {
        email: 'admin@example.com',
        password: 'admin-password',
      });

      expect(login.status).toBe(200);
      expect(login.body.user?.role).toBe('admin');
      expect(verifyAccessToken(login.body.token ?? '', config.jwtSecret).role).toBe('admin');
    });
  });
});
