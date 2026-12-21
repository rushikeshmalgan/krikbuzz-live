// Access tokens: JWT, HS256, signed with JWT_SECRET, valid for 7 days.
// Payload: { sub: user id, role, iat, exp } and nothing else.
import jwt from 'jsonwebtoken';
import type { AuthUser } from './types.js';

export const TOKEN_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError';
}

export function signAccessToken(user: AuthUser, secret: string): string {
  return jwt.sign({ role: user.role }, secret, {
    algorithm: 'HS256',
    subject: user.id,
    expiresIn: TOKEN_LIFETIME_SECONDS,
  });
}

// Returns who the token belongs to, or throws InvalidTokenError (safe to show).
export function verifyAccessToken(token: string, secret: string): AuthUser {
  let payload: string | jwt.JwtPayload;
  try {
    // Pinning the algorithm stops "alg: none" and algorithm-switching tricks:
    // only a token signed with HS256 and our secret is accepted.
    payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    throw new InvalidTokenError('Invalid or expired token', { cause: error });
  }

  if (typeof payload === 'string') {
    throw new InvalidTokenError('Invalid token');
  }
  // jsonwebtoken checks exp only if it is present, so require it here:
  // a token without exp would never expire.
  if (typeof payload.exp !== 'number') {
    throw new InvalidTokenError('Token has no expiry');
  }
  if (typeof payload.sub !== 'string' || payload.sub === '') {
    throw new InvalidTokenError('Invalid token');
  }
  const role: unknown = payload.role;
  if (role !== 'fan' && role !== 'admin') {
    throw new InvalidTokenError('Invalid token');
  }
  return { id: payload.sub, role };
}
