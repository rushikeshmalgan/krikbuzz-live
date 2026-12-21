// Creates the demo match and the admin user. Safe to run any number of times.
import type { Pool } from 'pg';
import { hashPassword } from '../auth/password.js';

export const DEMO_MATCH = {
  id: 'demo',
  teamA: 'India',
  teamB: 'Australia',
  oversPerInnings: 5,
} as const;

export interface SeedResult {
  matchCreated: boolean;
  adminCreated: boolean;
}

export class SeedError extends Error {
  override name = 'SeedError';
}

export async function seed(
  pool: Pool,
  admin: { email: string; password: string },
): Promise<SeedResult> {
  // Hash before the transaction starts, so the transaction stays short.
  const passwordHash = await hashPassword(admin.password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // DO NOTHING, not DO UPDATE: re-running the seed on a live database must never
    // reset last_seq, cycle or state.
    const match = await client.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ($1, $2, $3, 'live', 1, 0, $4, '{}')
       ON CONFLICT (id) DO NOTHING`,
      [DEMO_MATCH.id, DEMO_MATCH.teamA, DEMO_MATCH.teamB, DEMO_MATCH.oversPerInnings],
    );

    // email is citext, so the conflict check ignores case.
    const user = await client.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Admin', $2, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [admin.email, passwordHash],
    );

    // If someone signed up with the admin email first, don't promote them.
    const { rows } = await client.query<{ role: string }>(
      'SELECT role FROM users WHERE email = $1',
      [admin.email],
    );
    if (rows[0]?.role !== 'admin') {
      throw new SeedError(
        'ADMIN_EMAIL already belongs to a non-admin user; refusing to promote them. Use a different ADMIN_EMAIL.',
      );
    }

    await client.query('COMMIT');
    return { matchCreated: match.rowCount === 1, adminCreated: user.rowCount === 1 };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
