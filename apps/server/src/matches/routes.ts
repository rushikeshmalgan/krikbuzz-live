// GET /api/matches, GET /api/matches/:id/balls, POST /api/matches/:id/simulate
// (API_SPEC FR-MATCH-01, FR-FEED-01, FR-SIM-05).
import { Router } from 'express';
import type { Pool } from 'pg';
import { requireAdmin, requireAuth } from '../auth/middleware.js';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import type { Breaks } from '../sim/breaks.js';
import { applySimulateAction, ballsSince, listMatches } from './queries.js';
import type { MatchSummary } from './views.js';
import { ballsQuerySchema, simulateBodySchema } from './schemas.js';

const matchNotFound = (): AppError => new AppError(404, 'NOT_FOUND', 'Match not found');

export function createMatchesRouter({
  pool,
  jwtSecret,
  breaks,
  viewers,
  onStatus,
}: {
  pool: Pool;
  jwtSecret: string;
  // PRE_MATCH_MS and INNINGS_BREAK_MS: a match in a break shows it, with resumesAt.
  breaks: Breaks;
  // Open sockets watching a match in this process (hub.fanCount): the live viewer count.
  viewers: (matchId: string) => number;
  // After an admin's stop, start or reset: tells the match's fans (app.ts: a match_status
  // broadcast).
  onStatus: (match: MatchSummary) => void;
}): Router {
  const router = Router();
  const withViewers = (match: MatchSummary) => ({ ...match, viewers: viewers(match.id) });

  // A bare array (brief: "list of matches", with no wrapper object).
  router.get('/', async (_req, res) => {
    const matches = await listMatches(pool, breaks);
    res.status(200).json(matches.map(withViewers));
  });

  router.get('/:id/balls', async (req, res) => {
    // Validated before any query, so a bad `since` never reaches the database.
    const { since } = parseBody(ballsQuerySchema, req.query);
    const balls = await ballsSince(pool, req.params.id, since);
    if (balls === null) {
      throw matchNotFound();
    }
    res.status(200).json({ balls });
  });

  // The explicit params type: with middleware in front, Express can't infer :id itself.
  router.post<'/:id/simulate', { id: string }>(
    '/:id/simulate',
    requireAuth(jwtSecret),
    requireAdmin,
    async (req, res) => {
      // No body at all leaves req.body undefined: treat it as {} so the action defaults to start.
      const { action } = parseBody(simulateBodySchema, req.body ?? {});
      const match = await applySimulateAction(pool, req.params.id, action, breaks);
      if (match === null) {
        throw matchNotFound();
      }
      // The update has committed, so fans never hear of a status the database doesn't have.
      onStatus(match);
      res.status(200).json({ match: withViewers(match) });
    },
  );

  return router;
}
