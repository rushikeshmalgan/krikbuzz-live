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
    // How long a connection may sit unused before pg closes it (default 10 s). No query runs
    // during a 20 s pre-match break, so with the default the first ball after it opened a new
    // connection to Supabase (TCP, TLS and the password exchange, about 7 round trips): 853 ms
    // on the server, against 122 ms for the other balls (measured live, 25 Dec). 60 s outlasts
    // breaks of 20 s and 10 s (the defaults until 25 Dec, now none; a deployment can still set
    // them) and still closes a connection left idle for long, e.g. while an admin has stopped
    // play.
    idleTimeoutMillis: 60_000,
    // Pipeline mode: pg sends a query as soon as it is called, without waiting for the answer
    // to the one before on the same connection. Code that awaits each query works as before.
    // The simulator sends the four queries of a ball that opens and ends its over together,
    // so they cost one round trip (lockThenWrite in sim/simulator.ts).
    pipeline: true,
  });

  // An idle connection can be dropped by the network or by Supabase. Without this
  // listener that 'error' event would crash the whole process.
  pool.on('error', (error) => {
    console.error('Idle database connection error:', error.message);
  });

  return pool;
}
