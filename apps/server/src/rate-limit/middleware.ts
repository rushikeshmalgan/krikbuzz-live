import type { Request, RequestHandler } from 'express';
import { AppError } from '../http/errors.js';
import type { SlidingWindowLimiter } from './limiter.js';

// Express middleware around a limiter: refused requests get 429 RATE_LIMITED
// and a Retry-After header (seconds), and never reach the route handler.
export function rateLimit({
  limiter,
  key,
}: {
  limiter: SlidingWindowLimiter;
  key: (req: Request) => string;
}): RequestHandler {
  return (req, res, next) => {
    const decision = limiter.hit(key(req));
    if (decision.allowed) {
      next();
      return;
    }
    res.set('Retry-After', String(decision.retryAfterSeconds));
    next(new AppError(429, 'RATE_LIMITED', 'Too many requests, please try again later'));
  };
}
