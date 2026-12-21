import type { RequestHandler } from 'express';
import './types.js';
import { AppError } from '../http/errors.js';
import { InvalidTokenError, verifyAccessToken } from './tokens.js';

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required');

export function requireAuth(jwtSecret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header) return next(unauthorized());

    const spaceIndex = header.indexOf(' ');
    const scheme = spaceIndex === -1 ? header : header.slice(0, spaceIndex);
    const token = spaceIndex === -1 ? '' : header.slice(spaceIndex + 1).trim();

    if (scheme.toLowerCase() !== 'bearer' || token === '') {
      return next(unauthorized());
    }

    try {
      req.user = verifyAccessToken(token, jwtSecret);
    } catch (err) {
      return next(err instanceof InvalidTokenError ? unauthorized() : err);
    }
    next();
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') {
    return next(new AppError(403, 'FORBIDDEN', 'Admin access required'));
  }
  next();
};
