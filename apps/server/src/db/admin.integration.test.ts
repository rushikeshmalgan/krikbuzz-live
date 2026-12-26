// npm run admin:reset-password, against the local test database in TEST_DATABASE_URL (never
// Supabase). Without TEST_DATABASE_URL these tests are reported as skipped.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { AdminPasswordError, resetAdminPassword } from './admin.js';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';
import { seed } from './seed.js';

const testUrl = process.env.TEST_DATABASE_URL;
const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../scripts/reset-admin-password.ts', import.meta.url));

const ADMIN = { email: 'admin@example.com', password: 'old-admin-password' };
const NEW_PASSWORD = 'new-admin-password-2026';

describe.skipIf(testUrl === undefined || testUrl === '')(
  'admin password reset (TEST_DATABASE_URL)',
  () => {
    let pool: Pool;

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
      await pool.query('TRUNCATE users CASCADE');
      await seed(pool, ADMIN);
      await pool.query(
        "INSERT INTO users (email, name, password_hash, role) VALUES ('fan@example.com', 'Fan', $1, 'fan')",
        [await hashPassword('fan-password')],
      );
    });

    async function hashOf(email: string): Promise<string> {
      const { rows } = await pool.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE email = $1',
        [email],
      );
      return rows[0]?.password_hash ?? '';
    }

    async function everyUser(): Promise<{ email: string; role: string; password_hash: string }[]> {
      const { rows } = await pool.query<{ email: string; role: string; password_hash: string }>(
        'SELECT email, role, password_hash FROM users ORDER BY email',
      );
      return rows;
    }

    describe('resetAdminPassword', () => {
      it("sets the admin's password: the new one verifies, the old one no longer does", async () => {
        const fanBefore = await hashOf('fan@example.com');

        await resetAdminPassword(pool, { email: ADMIN.email, password: NEW_PASSWORD });

        const hash = await hashOf(ADMIN.email);
        expect(await verifyPassword(NEW_PASSWORD, hash)).toBe(true);
        expect(await verifyPassword(ADMIN.password, hash)).toBe(false);
        expect(hash).toMatch(/^\$2b\$10\$/); // the current bcrypt cost
        expect(await hashOf('fan@example.com')).toBe(fanBefore);
      });

      it('finds the admin whatever the case of the email (emails are case-insensitive)', async () => {
        await resetAdminPassword(pool, { email: 'ADMIN@Example.com', password: NEW_PASSWORD });

        expect(await verifyPassword(NEW_PASSWORD, await hashOf(ADMIN.email))).toBe(true);
      });

      it.each([
        ['no user has the email', 'nobody@example.com', /No user has ADMIN_EMAIL.*npm run seed/],
        ['the email belongs to a fan', 'fan@example.com', /not an admin/],
      ])(
        'changes nothing when %s, and the error names neither value',
        async (_label, email, message) => {
          const before = await everyUser();

          const error: unknown = await resetAdminPassword(pool, {
            email,
            password: NEW_PASSWORD,
          }).catch((caught: unknown) => caught);

          expect(error).toBeInstanceOf(AdminPasswordError);
          const text = (error as Error).message;
          expect(text).toMatch(message);
          expect(text).not.toContain(email);
          expect(text).not.toContain(NEW_PASSWORD);
          expect(await everyUser()).toEqual(before);
        },
      );

      it('refuses a password over 72 bytes, which login would refuse', async () => {
        const before = await everyUser();
        const long = 'é'.repeat(37); // 37 characters, 74 bytes

        await expect(
          resetAdminPassword(pool, { email: ADMIN.email, password: long }),
        ).rejects.toThrow(/longer than 72 bytes/);
        expect(await everyUser()).toEqual(before);
      });
    });

    describe('the script', () => {
      // The script as npm runs it, with the environment it would read from .env. Only the test
      // database's URL and fake values: the child never sees this process's environment.
      function runScript(admin: { email: string; password: string }) {
        return run(process.execPath, ['--import', 'tsx', SCRIPT], {
          env: {
            PATH: process.env.PATH,
            SYSTEMROOT: process.env.SYSTEMROOT,
            ...TEST_ENV,
            DATABASE_URL: testUrl,
            ADMIN_EMAIL: admin.email,
            ADMIN_PASSWORD: admin.password,
          },
        });
      }

      // 15 s, not the default 5: a fresh Node process on a cold clone compiles on first start.
      it('sets the password and prints one line, with neither the email nor the password', async () => {
        const { stdout, stderr } = await runScript({ email: ADMIN.email, password: NEW_PASSWORD });

        expect(stdout).toBe('Admin password updated.\n');
        expect(stderr).toBe('');
        expect(await verifyPassword(NEW_PASSWORD, await hashOf(ADMIN.email))).toBe(true);
      }, 15_000);

      // 15 s, not the default 5: a fresh Node process on a cold clone compiles on first start.
      it('exits with code 1 and a message without the values when there is no such admin', async () => {
        const failure = (await runScript({
          email: 'nobody@example.com',
          password: NEW_PASSWORD,
        }).catch((caught: unknown) => caught)) as { code: number; stdout: string; stderr: string };

        expect(failure.code).toBe(1);
        expect(failure.stdout).toBe('');
        expect(failure.stderr).toMatch(/No user has ADMIN_EMAIL/);
        expect(failure.stderr).not.toContain('nobody@example.com');
        expect(failure.stderr).not.toContain(NEW_PASSWORD);
      }, 15_000);
    });
  },
);
