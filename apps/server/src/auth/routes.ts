// POST /api/auth/signup and POST /api/auth/login (API_SPEC FR-AUTH-01, 02, 05).
import { Router } from 'express';
import type { Pool } from 'pg';
import { containsBlockedWord } from '../chat/word-list.js';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { createSlidingWindowLimiter } from '../rate-limit/limiter.js';
import { rateLimit } from '../rate-limit/middleware.js';
import { loginSchema, signupSchema } from './schemas.js';
import { signAccessToken } from './tokens.js';
import { createFan, findUserByCredentials, type PublicUser } from './users.js';

// The limit per window comes from AUTH_RATE_LIMIT_MAX (default 120, as in API_SPEC).
export const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;

function authResponse(user: PublicUser, jwtSecret: string): { token: string; user: PublicUser } {
  return { token: signAccessToken({ id: user.id, role: user.role }, jwtSecret), user };
}

export function createAuthRouter({
  pool,
  jwtSecret,
  rateLimitMax,
}: {
  pool: Pool;
  jwtSecret: string;
  rateLimitMax: number;
}): Router {
  const router = Router();

  // One limiter shared by signup and login: rateLimitMax requests per minute per client IP.
  // It runs before validation, so invalid requests count too (stops brute force).
  // req.ip is the real client IP because app.ts sets 'trust proxy' to the hop count.
  const limitByIp = rateLimit({
    limiter: createSlidingWindowLimiter({
      limit: rateLimitMax,
      windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    }),
    key: (req) => req.ip ?? 'unknown',
  });

  router.post('/signup', limitByIp, async (req, res) => {
    const input = parseBody(signupSchema, req.body);
    // Every fan sees a name (chat, leaderboard), so it gets the chat's word list. After the
    // body's own rules, before any query: a refused name costs no bcrypt hash. Login never
    // checks it, so a fan whose name a newer list refuses can still sign in.
    if (containsBlockedWord(input.name)) {
      throw new AppError(422, 'NAME_BLOCKED', 'That name isn’t allowed. Please pick another.');
    }
    const user = await createFan(pool, input);
    res.status(201).json(authResponse(user, jwtSecret));
  });

  router.post('/login', limitByIp, async (req, res) => {
    const { email, password } = parseBody(loginSchema, req.body);
    const user = await findUserByCredentials(pool, email, password);
    if (user === null) {
      // Same answer for an unknown email and a wrong password.
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    res.status(200).json(authResponse(user, jwtSecret));
  });

  return router;
}
