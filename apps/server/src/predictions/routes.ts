// POST /api/matches/:id/predictions (API_SPEC FR-PRED-01..03): any signed-in user, fan or admin.
// GET /api/matches/:id/leaderboard (FR-LB-01): no sign-in needed.
import { Router } from 'express';
import type { Pool } from 'pg';
import { requireAuth } from '../auth/middleware.js';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import type { LeaderboardCache } from './leaderboard.js';
import { createPrediction } from './queries.js';
import { predictionBodySchema } from './schemas.js';

export function createPredictionsRouter({
  pool,
  jwtSecret,
  leaderboard: board,
}: {
  pool: Pool;
  jwtSecret: string;
  // In memory until the match's next scored over (leaderboard.ts).
  leaderboard: LeaderboardCache;
}): Router {
  const router = Router();

  // The explicit params type: with middleware in front, Express can't infer :id itself.
  router.post<'/:id/predictions', { id: string }>(
    '/:id/predictions',
    requireAuth(jwtSecret),
    async (req, res) => {
      // Validated before any query, so a bad body never reaches the database.
      const { innings, over, bucket } = parseBody(predictionBodySchema, req.body);
      if (req.user === undefined) {
        // requireAuth always sets it; this only satisfies the type.
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }
      const prediction = await createPrediction(pool, {
        matchId: req.params.id,
        userId: req.user.id,
        innings,
        over,
        bucket,
      });
      res.status(201).json({ prediction });
    },
  );

  router.get('/:id/leaderboard', async (req, res) => {
    const leaderboard = await board.get(req.params.id);
    if (leaderboard === null) {
      throw new AppError(404, 'NOT_FOUND', 'Match not found');
    }
    res.status(200).json({ leaderboard });
  });

  return router;
}
