import express, { type Express } from 'express';
import type { Pool } from 'pg';
import { createAuthRouter } from './auth/routes.js';
import type { Config } from './config.js';
import { errorHandler, notFound } from './http/errors.js';

export interface AppDependencies {
  config: Config;
  pool: Pool;
}

// Builds the Express application: routes and middleware only.
// It does not listen on a port; server.ts does that. This keeps it importable in tests.
export function createApp({ config, pool }: AppDependencies): Express {
  const app = express();

  // Don't advertise "X-Powered-By: Express" to every client.
  app.disable('x-powered-by');

  // Trust exactly one proxy hop (Render's load balancer). req.ip is then the
  // address that proxy saw, taken from the last X-Forwarded-For entry. With
  // `true`, a client could put any address at the front and dodge per-IP limits.
  app.set('trust proxy', 1);

  // Parse JSON bodies; anything over 10 kB is refused (400) before it reaches a route.
  app.use(express.json({ limit: '10kb' }));

  // Health stays free of database calls, so uptime pings never depend on the database.
  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter({ pool, jwtSecret: config.jwtSecret }));

  // These two must stay last: unknown routes, then the single error formatter.
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
