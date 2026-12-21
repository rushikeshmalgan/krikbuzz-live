// npm run seed: creates the demo match and the admin user (from ADMIN_EMAIL / ADMIN_PASSWORD).
import { readConfigOrExit } from '../cli.js';
import { createPool } from '../db/pool.js';
import { DEMO_MATCH, seed } from '../db/seed.js';

const config = readConfigOrExit();
const pool = createPool(config.databaseUrl);

try {
  const result = await seed(pool, config.admin);
  console.log(
    `Match "${DEMO_MATCH.id}": ${result.matchCreated ? 'created' : 'already present, left unchanged'}`,
  );
  console.log(`Admin user: ${result.adminCreated ? 'created' : 'already present, left unchanged'}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
