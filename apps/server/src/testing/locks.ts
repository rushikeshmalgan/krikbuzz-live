// Test-only (excluded from the build): lets a concurrency test check that another connection
// is really waiting for a lock, not just slow.
import type { Pool } from 'pg';

// Resolves once another connection to the same database is blocked on a lock while running a
// query that matches `pattern` (SQL LIKE). A lock wait shows up within milliseconds; the 2 s
// default keeps the failure message inside vitest's 5 s test timeout.
export async function waitUntilBlocked(
  pool: Pool,
  pattern: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()
         AND wait_event_type = 'Lock' AND query LIKE $1`,
      [pattern],
    );
    if (Number(rows[0]?.n) > 0) return;
    if (Date.now() > deadline) throw new Error(`No query like ${pattern} waited for a lock`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
