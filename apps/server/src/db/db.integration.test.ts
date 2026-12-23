// Runs against the local test database in TEST_DATABASE_URL, never the main one.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '../auth/password.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { runMigrations, type MigrationResult } from './migrate.js';
import { MIGRATIONS_DIR } from './migrations.js';
import { createPool } from './pool.js';
import { seed, SeedError } from './seed.js';

const testUrl = process.env.TEST_DATABASE_URL;
const admin = { email: 'admin@example.com', password: 'admin-password' };

describe.skipIf(testUrl === undefined || testUrl === '')('database (TEST_DATABASE_URL)', () => {
  let pool: Pool;
  let firstRun: MigrationResult;

  beforeAll(async () => {
    const url = testUrl ?? '';
    assertSafeTestDatabaseUrl(url, process.env.DATABASE_URL);
    pool = createPool(url);
    await resetTestDatabase(pool);
    firstRun = await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function tableNames(): Promise<string[]> {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    return rows.map((row) => row.table_name);
  }

  // Runs fn inside a transaction that is always rolled back, so it leaves no data behind.
  async function inRolledBackTransaction(fn: (tx: PoolClient) => Promise<void>): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await fn(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  describe('migrations', () => {
    it('the first run applies every migration in order and creates every table', async () => {
      expect(firstRun.applied).toEqual(['001_initial_schema.sql', '002_commentary_source.sql']);
      expect(await tableNames()).toEqual([
        'balls',
        'chat_messages',
        'matches',
        'predictions',
        'schema_migrations',
        'scored_overs',
        'users',
      ]);
    });

    it('a second run applies nothing and changes nothing', async () => {
      const before = await pool.query('SELECT * FROM schema_migrations ORDER BY version');

      const secondRun = await runMigrations(pool);

      const after = await pool.query('SELECT * FROM schema_migrations ORDER BY version');
      expect(secondRun.applied).toEqual([]);
      expect(after.rows).toEqual(before.rows);
    });

    it('rolls back a failing migration completely', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'krikbuzz-bad-migration-'));
      try {
        await cp(MIGRATIONS_DIR, dir, { recursive: true });
        // 999: after every real migration, so it is the only one still pending.
        await writeFile(
          path.join(dir, '999_broken.sql'),
          'CREATE TABLE half_done (id int);\nSELECT 1 / 0;\n',
        );

        await expect(runMigrations(pool, dir)).rejects.toThrow(/999_broken\.sql/);

        const recorded = await pool.query("SELECT 1 FROM schema_migrations WHERE version = '999'");
        expect(recorded.rowCount).toBe(0);
        expect(await tableNames()).not.toContain('half_done');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('constraints', () => {
    it('rejects over 0, because overs are 1-based', async () => {
      await inRolledBackTransaction(async (tx) => {
        await tx.query("INSERT INTO matches (id, team_a, team_b) VALUES ('c1', 'A', 'B')");

        await expect(
          tx.query(
            `INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs,
                                batter, bowler, score_runs, score_wkts)
             VALUES ('c1', 1, 1, 1, 0, 1, true, 0, 'x', 'y', 0, 0)`,
          ),
        ).rejects.toMatchObject({ code: '23514' });
      });
    });

    it('allows one prediction per user per over per cycle (23505 on the second)', async () => {
      await inRolledBackTransaction(async (tx) => {
        await tx.query("INSERT INTO matches (id, team_a, team_b) VALUES ('c2', 'A', 'B')");
        const { rows } = await tx.query<{ id: string }>(
          "INSERT INTO users (email, name, password_hash) VALUES ('fan@example.com', 'Fan', 'x') RETURNING id",
        );
        const insertPrediction = `INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket)
                                  VALUES ($1, 'c2', 1, 1, 1, '0-5')`;
        await tx.query(insertPrediction, [rows[0]?.id]);

        await expect(tx.query(insertPrediction, [rows[0]?.id])).rejects.toMatchObject({
          code: '23505',
        });
      });
    });
  });

  describe('commentary_source (migration 002)', () => {
    // Inserts one ball with the given commentary and source into match 'c3'.
    async function insertBall(
      tx: PoolClient,
      seq: number,
      commentary: string | null,
      source: string | null,
    ): Promise<void> {
      await tx.query(
        `INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs,
                            batter, bowler, score_runs, score_wkts, commentary, commentary_source)
         VALUES ('c3', $1, 1, 1, 1, 1, true, 0, 'x', 'y', 0, 0, $2, $3)`,
        [seq, commentary, source],
      );
    }

    it("accepts 'template' and 'ai' with a line, and no line with no source (balls stored before 002)", async () => {
      await inRolledBackTransaction(async (tx) => {
        await tx.query("INSERT INTO matches (id, team_a, team_b) VALUES ('c3', 'A', 'B')");

        await insertBall(tx, 1, 'A to B, no run.', 'template');
        await insertBall(tx, 2, 'An AI line.', 'ai');
        await insertBall(tx, 3, null, null);

        const { rows } = await tx.query('SELECT commentary_source FROM balls ORDER BY seq');
        expect(rows).toEqual([
          { commentary_source: 'template' },
          { commentary_source: 'ai' },
          { commentary_source: null },
        ]);
      });
    });

    it("rejects any source other than 'template' or 'ai' (23514)", async () => {
      await inRolledBackTransaction(async (tx) => {
        await tx.query("INSERT INTO matches (id, team_a, team_b) VALUES ('c3', 'A', 'B')");

        await expect(insertBall(tx, 1, 'A line.', 'llm')).rejects.toMatchObject({ code: '23514' });
      });
    });

    it.each([
      ['a line with no source', 'A line.', null],
      ['a source with no line', null, 'template'],
    ])(
      'rejects %s: a line and its source are stored together (23514)',
      async (_label, commentary, source) => {
        await inRolledBackTransaction(async (tx) => {
          await tx.query("INSERT INTO matches (id, team_a, team_b) VALUES ('c3', 'A', 'B')");

          await expect(insertBall(tx, 1, commentary, source)).rejects.toMatchObject({
            code: '23514',
          });
        });
      },
    );
  });

  describe('seed', () => {
    beforeEach(async () => {
      await pool.query(
        'TRUNCATE predictions, scored_overs, chat_messages, balls, matches, users CASCADE',
      );
    });

    it('creates the demo match and the admin, and a second run creates nothing', async () => {
      const first = await seed(pool, admin);
      const second = await seed(pool, admin);

      expect(first).toEqual({ matchCreated: true, adminCreated: true });
      expect(second).toEqual({ matchCreated: false, adminCreated: false });

      const matches = await pool.query(
        'SELECT id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state FROM matches',
      );
      expect(matches.rows).toEqual([
        {
          id: 'demo',
          team_a: 'India',
          team_b: 'Australia',
          status: 'live',
          cycle: 1,
          last_seq: '0', // bigint comes back as a string from pg
          overs_per_innings: 5,
          state: {},
        },
      ]);

      const users = await pool.query<{ email: string; role: string; password_hash: string }>(
        'SELECT email, role, password_hash FROM users',
      );
      expect(users.rowCount).toBe(1);
      expect(users.rows[0]?.role).toBe('admin');
      expect(users.rows[0]?.password_hash).not.toBe(admin.password);
      expect(await verifyPassword(admin.password, users.rows[0]?.password_hash ?? '')).toBe(true);
    });

    it('never resets a match that is already running', async () => {
      await seed(pool, admin);
      await pool.query(
        `UPDATE matches SET last_seq = 42, cycle = 3, state = '{"innings": 2}' WHERE id = 'demo'`,
      );

      await seed(pool, admin);

      const { rows } = await pool.query('SELECT last_seq, cycle, state FROM matches');
      expect(rows).toEqual([{ last_seq: '42', cycle: 3, state: { innings: 2 } }]);
    });

    it('matches the admin email case-insensitively (citext)', async () => {
      await seed(pool, admin);

      const again = await seed(pool, { ...admin, email: 'ADMIN@Example.com' });

      const { rowCount } = await pool.query('SELECT 1 FROM users');
      expect(again.adminCreated).toBe(false);
      expect(rowCount).toBe(1);
    });

    it('refuses to promote an existing non-admin user who has the admin email', async () => {
      await pool.query(
        "INSERT INTO users (email, name, password_hash) VALUES ('admin@example.com', 'Squatter', 'x')",
      );

      await expect(seed(pool, admin)).rejects.toBeInstanceOf(SeedError);

      const { rows } = await pool.query('SELECT role FROM users');
      expect(rows).toEqual([{ role: 'fan' }]);
      const matches = await pool.query('SELECT 1 FROM matches');
      expect(matches.rowCount).toBe(0); // the whole seed rolled back
    });
  });
});
