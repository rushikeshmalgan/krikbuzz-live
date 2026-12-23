// POST /api/matches/:id/chat (API_SPEC FR-CHAT-01..03): any signed-in user, fan or admin.
// GET /api/matches/:id/chat (ours): the recent messages, no sign-in needed.
import { Router } from 'express';
import type { Pool } from 'pg';
import { requireAuth } from '../auth/middleware.js';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import type { Hub } from '../realtime/hub.js';
import { createSlidingWindowLimiter } from '../rate-limit/limiter.js';
import { enforceRateLimit } from '../rate-limit/middleware.js';
import type { Moderator } from './moderation.js';
import { insertChatMessage, recentChatMessages } from './queries.js';
import { chatBodySchema, chatQuerySchema } from './schemas.js';

// The brief: 5 messages per 10 seconds. Per user (API_SPEC ASSUMPTION).
export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;

const matchNotFound = (): AppError => new AppError(404, 'NOT_FOUND', 'Match not found');

export function createChatRouter({
  pool,
  jwtSecret,
  hub,
  moderator,
}: {
  pool: Pool;
  jwtSecret: string;
  hub: Pick<Hub, 'broadcast'>;
  moderator: Moderator;
}): Router {
  const router = Router();

  // In memory, in this server process: a second instance would need a shared store (Redis, G1).
  const limiter = createSlidingWindowLimiter({
    limit: CHAT_RATE_LIMIT,
    windowMs: CHAT_RATE_WINDOW_MS,
  });

  // The checks, in this order: 401 (requireAuth), 400, 429, 422, then store (404) and 201.
  // The explicit params type: with middleware in front, Express can't infer :id itself.
  router.post<'/:id/chat', { id: string }>(
    '/:id/chat',
    requireAuth(jwtSecret),
    async (req, res) => {
      const { text } = parseBody(chatBodySchema, req.body);
      if (req.user === undefined) {
        // requireAuth always sets it; this only satisfies the type.
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }
      // After validation, so a refused body never uses up one of the 5. Every attempt that gets
      // past this line counts, even if moderation then blocks it: blocked abuse can't be retried
      // faster than clean messages. All in memory, so a flood never reaches the database.
      enforceRateLimit({ limiter, key: req.user.id, res });
      if ((await moderator.moderate(text)) === 'block') {
        throw new AppError(422, 'MESSAGE_BLOCKED', 'Message blocked by moderation');
      }
      const message = await insertChatMessage(pool, {
        matchId: req.params.id,
        userId: req.user.id,
        text,
      });
      if (message === null) {
        throw matchNotFound();
      }
      // The INSERT has returned, so the message is committed: fans never see one the database
      // doesn't have. A blocked message never gets here, so it is neither stored nor sent.
      hub.broadcast(req.params.id, { type: 'chat', ...message });
      res.status(201).json({ message });
    },
  );

  router.get('/:id/chat', async (req, res) => {
    // Validated before any query, so a bad limit never reaches the database.
    const { limit } = parseBody(chatQuerySchema, req.query);
    const messages = await recentChatMessages(pool, req.params.id, limit);
    if (messages === null) {
      throw matchNotFound();
    }
    res.status(200).json({ messages });
  });

  return router;
}
