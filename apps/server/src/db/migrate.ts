// Applies pending SQL migrations and records each one in schema_migrations.
import type { Pool } from 'pg';
import {
  loadMigrationFiles,
  MigrationError,
  MIGRATIONS_DIR,
  planMigrations,
  type AppliedMigration,
} from './migrations.js';

// Any fixed number works; it just has to be the same for every process running migrations.
const MIGRATION_LOCK_ID = 727001;

export interface MigrationResult {
  applied: string[]; // file names applied in this run; empty when already up to date
}

export async function runMigrations(pool: Pool, dir = MIGRATIONS_DIR): Promise<MigrationResult> {
  const files = await loadMigrationFiles(dir);

  // One client (one connection) for the whole run, so the advisory lock and the
  // transactions below all happen on the same session.
  const client = await pool.connect();
  try {
    // Waits if another process (e.g. a second instance during a deploy) is migrating.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version    text PRIMARY KEY,
          name       text NOT NULL,
          checksum   text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`);
      const { rows } = await client.query<AppliedMigration>(
        'SELECT version, checksum FROM schema_migrations ORDER BY version',
      );
      const pending = planMigrations(files, rows);

      for (const migration of pending) {
        // Each migration and its schema_migrations row commit together, or not at all.
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
            [migration.version, migration.name, migration.checksum],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          const reason = error instanceof Error ? error.message : String(error);
          throw new MigrationError(
            `Migration ${migration.fileName} failed and was rolled back: ${reason}`,
            {
              cause: error,
            },
          );
        }
      }

      return { applied: pending.map((migration) => migration.fileName) };
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.release();
  }
}
