// npm run admin:reset-password: a new password for the admin user that npm run seed created.
import type { Pool } from 'pg';
import { hashPassword } from '../auth/password.js';
import { MAX_PASSWORD_BYTES } from '../auth/schemas.js';

export class AdminPasswordError extends Error {
  override name = 'AdminPasswordError';
}

// Sets the password of the admin with this email. It never creates or promotes a user, and
// its errors name the variables, never their values (the script prints them).
export async function resetAdminPassword(
  pool: Pool,
  admin: { email: string; password: string },
): Promise<void> {
  // Login refuses longer passwords (bcrypt reads only 72 bytes), so the admin could never log in.
  if (Buffer.byteLength(admin.password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AdminPasswordError(
      `ADMIN_PASSWORD is longer than ${MAX_PASSWORD_BYTES} bytes, so login would refuse it. Nothing was changed.`,
    );
  }
  const passwordHash = await hashPassword(admin.password);

  // email is citext, so the match ignores case, as login does.
  const updated = await pool.query(
    "UPDATE users SET password_hash = $2 WHERE email = $1 AND role = 'admin'",
    [admin.email, passwordHash],
  );
  if (updated.rowCount === 1) {
    return;
  }
  const existing = await pool.query('SELECT 1 FROM users WHERE email = $1', [admin.email]);
  throw new AdminPasswordError(
    existing.rowCount === 0
      ? 'No user has ADMIN_EMAIL. Run npm run seed to create the admin. Nothing was changed.'
      : 'The user with ADMIN_EMAIL is not an admin, so its password was not changed.',
  );
}
