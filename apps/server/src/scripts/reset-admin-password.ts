// npm run admin:reset-password: sets the password of the admin user (found by ADMIN_EMAIL) to
// ADMIN_PASSWORD, on the database in DATABASE_URL, as migrate and seed do. Prints neither value.
import { readConfigOrExit } from '../cli.js';
import { AdminPasswordError, resetAdminPassword } from '../db/admin.js';
import { createPool } from '../db/pool.js';
import { errorLabel } from '../log.js';

const config = readConfigOrExit();
const pool = createPool(config.databaseUrl);

try {
  await resetAdminPassword(pool, config.admin);
  console.log('Admin password updated.');
} catch (error) {
  // Our own messages name variables, never values. Anything else is shown by type and code
  // only: a database error message can name the database user or host.
  console.error(
    error instanceof AdminPasswordError
      ? error.message
      : `Could not reset the admin password: ${errorLabel(error)}`,
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
