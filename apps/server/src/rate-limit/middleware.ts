import type { Request, RequestHandler, Response } from 'express';
import { AppError } from '../http/errors.js';
import type { SlidingWindowLimiter } from './limiter.js';

// The answer to a refused request: 429 RATE_LIMITED, with a Retry-After header (seconds).
function tooManyRequests(res: Response, retryAfterSeconds: number): AppError {
  res.set('Retry-After', String(retryAfterSeconds));
  return new AppError(429, 'RATE_LIMITED', 'Too many requests, please try again later');
}

// Express middleware around a limiter: refused requests never reach the route handler.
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
    next(tooManyRequests(res, decision.retryAfterSeconds));
  };
}

// The same check called inside a route handler, for a route that must validate the body
// before counting (chat: a 400 comes before a 429). Throws the 429.
export function enforceRateLimit({
  limiter,
  key,
  res,
}: {
  limiter: SlidingWindowLimiter;
  key: string;
  res: Response;
}): void {
  const decision = limiter.hit(key);
  if (!decision.allowed) {
    throw tooManyRequests(res, decision.retryAfterSeconds);
  }
}
