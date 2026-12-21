import express, { type Express } from 'express';

// Builds the Express application: routes and middleware only.
// It does not listen on a port; server.ts does that. This keeps it importable in tests.
export function createApp(): Express {
  const app = express();

  // Don't advertise "X-Powered-By: Express" to every client.
  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  return app;
}
