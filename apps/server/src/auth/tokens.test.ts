import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import {
  InvalidTokenError,
  signAccessToken,
  TOKEN_LIFETIME_SECONDS,
  verifyAccessToken,
} from './tokens.js';

const SECRET = 'test-secret-that-is-at-least-32-characters';
const USER = { id: '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b', role: 'fan' as const };

function decodeParts(token: string): { header: jwt.JwtHeader; payload: jwt.JwtPayload } {
  const decoded = jwt.decode(token, { complete: true });
  if (decoded === null || typeof decoded.payload === 'string') {
    throw new Error('not a JWT');
  }
  return { header: decoded.header, payload: decoded.payload };
}

describe('signAccessToken', () => {
  it('signs { sub, role } with HS256 and a 7-day expiry', () => {
    const { header, payload } = decodeParts(signAccessToken(USER, SECRET));

    expect(header.alg).toBe('HS256');
    expect(payload.sub).toBe(USER.id);
    expect(payload.role).toBe('fan');
    expect(TOKEN_LIFETIME_SECONDS).toBe(7 * 24 * 60 * 60);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(TOKEN_LIFETIME_SECONDS);
  });

  it('puts nothing else in the token (no email, name or password hash)', () => {
    const { payload } = decodeParts(signAccessToken(USER, SECRET));

    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'role', 'sub']);
  });
});

describe('verifyAccessToken', () => {
  it('returns { id, role } for a token it signed', () => {
    expect(verifyAccessToken(signAccessToken(USER, SECRET), SECRET)).toEqual(USER);
  });

  it('works for admins too', () => {
    const admin = { ...USER, role: 'admin' as const };

    expect(verifyAccessToken(signAccessToken(admin, SECRET), SECRET)).toEqual(admin);
  });

  const now = Math.floor(Date.now() / 1000);

  it.each([
    ['garbage', 'not-a-jwt'],
    ['an empty string', ''],
    ['the wrong secret', signAccessToken(USER, 'another-secret-that-is-32-characters-long')],
    [
      'an expired token',
      jwt.sign({ role: 'fan', exp: now - 60, iat: now - 120 }, SECRET, { subject: USER.id }),
    ],
    [
      'another algorithm with the same secret (HS512): only HS256 is accepted',
      jwt.sign({ role: 'fan' }, SECRET, { algorithm: 'HS512', subject: USER.id, expiresIn: 60 }),
    ],
    [
      'an unsigned token (alg "none")',
      [
        Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
        Buffer.from(
          JSON.stringify({ sub: USER.id, role: 'admin', iat: now, exp: now + 60 }),
        ).toString('base64url'),
        '',
      ].join('.'),
    ],
    ['a token with no exp', jwt.sign({ role: 'fan' }, SECRET, { subject: USER.id })],
    ['a token with no sub', jwt.sign({ role: 'fan' }, SECRET, { expiresIn: 60 })],
    [
      'a token with an unknown role',
      jwt.sign({ role: 'superuser' }, SECRET, { subject: USER.id, expiresIn: 60 }),
    ],
  ])('rejects %s with InvalidTokenError', (_label, token) => {
    expect(() => verifyAccessToken(token, SECRET)).toThrow(InvalidTokenError);
  });
});
