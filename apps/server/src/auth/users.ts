// Database access for users. Parameterised SQL only.
import { randomUUID } from 'node:crypto';
import pg, { type Pool } from 'pg';
import { AppError } from '../http/errors.js';
import { hashPassword, verifyPassword } from './password.js';
import type { Role } from './types.js';

// What the API may show about a user (never the password hash).
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

const PUBLIC_COLUMNS = 'id, email, name, role';

// Signup always creates a fan: the role is not taken from the request.
export async function createFan(
  pool: Pool,
  input: { email: string; password: string; name: string },
): Promise<PublicUser> {
  const passwordHash = await hashPassword(input.password);
  try {
    const { rows } = await pool.query<PublicUser>(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING ${PUBLIC_COLUMNS}`,
      [input.email, input.name, passwordHash],
    );
    const user = rows[0];
    if (user === undefined) {
      throw new Error('INSERT ... RETURNING returned no row');
    }
    return user;
  } catch (error) {
    // The UNIQUE constraint decides, not a check before the insert: two
    // simultaneous signups with one email can't both succeed. (23505 = unique violation)
    if (
      error instanceof pg.DatabaseError &&
      error.code === '23505' &&
      error.constraint === 'users_email_key'
    ) {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw error;
  }
}

// A real bcrypt hash of a random password, made once. Comparing against it when
// the email doesn't exist makes that path take as long as a wrong password, so
// response times don't reveal which emails have accounts. It is made by
// hashPassword, so it always has the same cost as real hashes.
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomUUID());
  return dummyHash;
}

// Returns the user if the email and password match, otherwise null.
export async function findUserByCredentials(
  pool: Pool,
  email: string,
  password: string,
): Promise<PublicUser | null> {
  // email is citext, so this lookup ignores case.
  const { rows } = await pool.query<PublicUser & { password_hash: string }>(
    `SELECT ${PUBLIC_COLUMNS}, password_hash FROM users WHERE email = $1`,
    [email],
  );
  const row = rows[0];
  if (row === undefined) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }
  if (!(await verifyPassword(password, row.password_hash))) {
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}
