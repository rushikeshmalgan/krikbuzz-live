// POST /api/matches/:id/ask (API_SPEC [contract], FR-AI-02..04): any signed-in user, fan or
// admin. What the answer says is ask.ts's job; this route checks, in this order: 401
// (requireAuth), 400, 429 (5 a minute per user), then 404 and 200 { answer }.
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { createSlidingWindowLimiter } from '../rate-limit/limiter.js';
import { enforceRateLimit } from '../rate-limit/middleware.js';
import type { Asker } from './ask.js';

export const MAX_QUESTION_LENGTH = 300;
// API_SPEC (ours): 5 questions a minute per user. Each one can cost an LLM call.
export const ASK_RATE_LIMIT = 5;
export const ASK_RATE_WINDOW_MS = 60_000;

const LENGTH_MESSAGE = `question must be 1–${MAX_QUESTION_LENGTH} characters`;

// { question } is the brief's body. Trimmed first, so "   " is empty and refused. Characters
// are counted as Unicode code points, like the chat text (an emoji counts once).
export const askBodySchema = z.object(
  {
    question: z
      .string({ error: 'question must be a string' })
      .trim()
      .refine((value) => {
        const count = [...value].length;
        return count >= 1 && count <= MAX_QUESTION_LENGTH;
      }, LENGTH_MESSAGE),
  },
  { error: 'Request body must be a JSON object' },
);

export function createAskRouter({ jwtSecret, asker }: { jwtSecret: string; asker: Asker }): Router {
  const router = Router();

  // In memory, in this server process, like the chat limiter.
  const limiter = createSlidingWindowLimiter({
    limit: ASK_RATE_LIMIT,
    windowMs: ASK_RATE_WINDOW_MS,
  });

  // The explicit params type: with middleware in front, Express can't infer :id itself.
  router.post<'/:id/ask', { id: string }>('/:id/ask', requireAuth(jwtSecret), async (req, res) => {
    const { question } = parseBody(askBodySchema, req.body);
    if (req.user === undefined) {
      // requireAuth always sets it; this only satisfies the type.
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    // After validation, so a refused body never uses up one of the 5.
    enforceRateLimit({ limiter, key: req.user.id, res });
    const answer = await asker.ask(req.params.id, question);
    if (answer === null) {
      throw new AppError(404, 'NOT_FOUND', 'Match not found');
    }
    res.status(200).json({ answer });
  });

  return router;
}
