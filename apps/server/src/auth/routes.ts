// POST /api/auth/signup and POST /api/auth/login (API_SPEC FR-AUTH-01, 02, 05).
import { Router } from 'express';
import type { Pool } from 'pg';
import { AppError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { createSlidingWindowLimiter } from '../rate-limit/limiter.js';
import { rateLimit } from '../rate-limit/middleware.js';
import { loginSchema, signupSchema } from './schemas.js';
import { signAccessToken } from './tokens.js';
import { createFan, findUserByCredentials, type PublicUser } from './users.js';

export const AUTH_RATE_LIMIT = { limit: 10, windowMs: 60_000 };

function authResponse(user: PublicUser, jwtSecret: string): { token: string; user: PublicUser } {
  return { token: signAccessToken({ id: user.id, role: user.role }, jwtSecret), user };
}

export function createAuthRouter({ pool, jwtSecret }: { pool: Pool; jwtSecret: string }): Router {
  const router = Router();

  // One limiter shared by signup and login: 10 requests per minute per client IP.
  // It runs before validation, so invalid requests count too (stops brute force).
  // req.ip is the real client IP because app.ts sets 'trust proxy' to 1.
  const limitByIp = rateLimit({
    limiter: createSlidingWindowLimiter(AUTH_RATE_LIMIT),
    key: (req) => req.ip ?? 'unknown',
  });

  router.post('/signup', limitByIp, async (req, res) => {
    const input = parseBody(signupSchema, req.body);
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
