// Test-only helpers (excluded from the build). They protect the real database:
// tests may only wipe a database whose name ends in _test.
import type { Pool } from 'pg';

const TEST_SUFFIX = '_test';
// URL hostnames keep the brackets around IPv6 addresses, hence '[::1]'.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function assertSafeTestDatabaseUrl(testUrl: string, mainUrl: string | undefined): void {
  const url = new URL(testUrl);
  // Tests wipe their database, so it must live on this machine: never Supabase,
  // even if someone creates a database there whose name ends in _test.
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error('TEST_DATABASE_URL must point to a local database (localhost)');
  }
  const databaseName = url.pathname.replace(/^\//, '');
  if (!databaseName.endsWith(TEST_SUFFIX)) {
    throw new Error(`TEST_DATABASE_URL must name a database ending in ${TEST_SUFFIX}`);
  }
  if (mainUrl !== undefined && testUrl === mainUrl) {
    throw new Error('TEST_DATABASE_URL must not be the same as DATABASE_URL');
  }
}

// Drops everything in the test database's public schema. Checks the name again on
// the server side, so it cannot run against a database that isn't a test one.
export async function resetTestDatabase(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
  const name = rows[0]?.name ?? '';
  if (!name.endsWith(TEST_SUFFIX)) {
    throw new Error(
      `Refusing to reset database "${name}": its name does not end in ${TEST_SUFFIX}`,
    );
  }
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
}
