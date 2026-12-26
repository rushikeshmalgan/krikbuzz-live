import express, { type Express } from 'express';
import type { Pool } from 'pg';
import { createAsker, type Asker } from './ai/ask.js';
import { loadFacts } from './ai/facts.js';
import { createLlmLimiter } from './ai/limiter.js';
import { createAskRouter } from './ai/routes.js';
import { createAuthRouter } from './auth/routes.js';
import type { Moderator } from './chat/moderation.js';
import { createChatRouter } from './chat/routes.js';
import type { Config } from './config.js';
import { cors } from './http/cors.js';
import { errorHandler, notFound } from './http/errors.js';
import { logProxyChain } from './http/proxy-chain.js';
import { serveWebApp } from './http/web-app.js';
import { createMatchesRouter } from './matches/routes.js';
import {
  createLeaderboardCache,
  leaderboardFor,
  type LeaderboardCache,
} from './predictions/leaderboard.js';
import { createPredictionsRouter } from './predictions/routes.js';
import type { Hub } from './realtime/hub.js';
import { summaryStatusMessage } from './realtime/match-status.js';

export interface AppDependencies {
  config: Config;
  pool: Pool;
  // The WebSocket rooms: chat messages are broadcast through it.
  hub: Hub;
  // Chat moderation (the word list, later with the LLM; a fake in tests).
  moderator: Moderator;
  // Ask (T-015). server.ts passes one with the configured LLM; the default has none, so it
  // answers simple questions from the facts and says AI is unavailable for the rest.
  asker?: Asker;
  // The web app's static export to serve after the API (http/web-app.ts), or null for the API
  // alone. index.ts passes it when the web app is built; tests leave it out.
  webDir?: string | null;
  // GET /leaderboard's board in memory. server.ts passes the one its scored-over listener
  // clears; the default (an app on its own, in tests) has no simulator, so nothing changes it.
  leaderboard?: LeaderboardCache;
}

// Builds the Express application: routes and middleware only.
// It does not listen on a port; server.ts does that. This keeps it importable in tests.
export function createApp({
  config,
  pool,
  hub,
  moderator,
  asker = createAsker({
    loadFacts: (matchId) => loadFacts(pool, matchId, config.simulator),
    provider: null,
    // No LLM, so no call is ever taken.
    limiter: createLlmLimiter({ perMinute: 0, perDay: 0 }),
  }),
  webDir = null,
  leaderboard = createLeaderboardCache((matchId) => leaderboardFor(pool, matchId)),
}: AppDependencies): Express {
  const app = express();

  // Don't advertise "X-Powered-By: Express" to every client.
  app.disable('x-powered-by');

  // Trust exactly TRUST_PROXY_HOPS proxies (default 1: Render's load balancer).
  // req.ip is then the entry that many hops back from the end of X-Forwarded-For.
  // Anything a client writes in front of it is ignored. With `true`, a client could
  // put any address at the front and dodge per-IP limits.
  app.set('trust proxy', config.trustProxyHops);

  // First, so every response (errors and 429s included) carries the CORS headers.
  app.use(cors(config.corsOrigins));

  // Parse JSON bodies; anything over 10 kB is refused (400) before it reaches a route.
  app.use(express.json({ limit: '10kb' }));

  // Health stays free of database calls, so uptime pings never depend on the database.
  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  if (config.logProxyChain) {
    app.use('/api/auth', logProxyChain(config.trustProxyHops));
  }
  app.use(
    '/api/auth',
    createAuthRouter({ pool, jwtSecret: config.jwtSecret, rateLimitMax: config.authRateLimitMax }),
  );
  app.use(
    '/api/matches',
    createMatchesRouter({
      pool,
      jwtSecret: config.jwtSecret,
      breaks: config.simulator,
      viewers: (matchId) => hub.fanCount(matchId),
      onStatus: (match) => {
        hub.broadcast(match.id, summaryStatusMessage(match));
      },
    }),
  );
  app.use(
    '/api/matches',
    createPredictionsRouter({ pool, jwtSecret: config.jwtSecret, leaderboard }),
  );
  app.use('/api/matches', createChatRouter({ pool, jwtSecret: config.jwtSecret, hub, moderator }));
  app.use('/api/matches', createAskRouter({ jwtSecret: config.jwtSecret, asker }));

  // An unknown /api path is a JSON 404 here, so the web app below never answers it.
  app.use('/api', notFound);
  // The web app, when built: its files, then index.html for any page path.
  if (webDir !== null) {
    app.use(serveWebApp(webDir));
  }

  // These two must stay last: unknown routes, then the single error formatter.
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
