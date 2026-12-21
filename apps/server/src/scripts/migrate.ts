// npm run migrate: applies pending migrations to DATABASE_URL.
import { readConfigOrExit } from '../cli.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';

const config = readConfigOrExit();
const pool = createPool(config.databaseUrl);

try {
  const { applied } = await runMigrations(pool);
  if (applied.length === 0) {
    console.log('No pending migrations. The database is up to date.');
  }
  for (const fileName of applied) {
    console.log(`Applied ${fileName}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
