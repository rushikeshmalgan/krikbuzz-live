import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// Supabase's CA certificate (public, not a secret). Same relative path from src/db and dist/db.
export const SUPABASE_CA_PATH = fileURLToPath(
  new URL('../../certs/supabase-ca.crt', import.meta.url),
);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export type SslOptions = false | { ca: string; rejectUnauthorized: true };

// Local databases (the test database) use no SSL. Every remote database (Supabase)
// uses SSL and must prove it is Supabase: rejectUnauthorized checks its certificate
// against Supabase's own CA, which Node does not trust by default.
export function sslOptionsFor(databaseUrl: string, caPath = SUPABASE_CA_PATH): SslOptions {
  if (LOCAL_HOSTS.has(new URL(databaseUrl).hostname)) {
    return false;
  }
  let ca: string;
  try {
    ca = readFileSync(caPath, 'utf8');
  } catch {
    throw new Error(
      `Supabase CA certificate not found at ${caPath}. Download it from the Supabase dashboard ` +
        '(Database settings > SSL Configuration > Download certificate) and save it there.',
    );
  }
  return { ca, rejectUnauthorized: true };
}

export function createPool(databaseUrl: string): pg.Pool {
  // pg lets ?sslmode=... in the URL replace the ssl object below, which could
  // silently turn certificate checks off, so refuse it.
  if (new URL(databaseUrl).searchParams.has('sslmode')) {
    throw new Error('Remove ?sslmode=... from the database URL: SSL is configured in db/pool.ts');
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: sslOptionsFor(databaseUrl),
    // Small on purpose: Supabase's free session pooler allows few connections.
    max: 5,
  });

  // An idle connection can be dropped by the network or by Supabase. Without this
  // listener that 'error' event would crash the whole process.
  pool.on('error', (error) => {
    console.error('Idle database connection error:', error.message);
  });

  return pool;
}
