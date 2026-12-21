import bcrypt from 'bcrypt';

// 2^12 rounds: about a quarter of a second per hash. Slow enough to make
// guessing stolen hashes expensive, fast enough for signup and login.
export const BCRYPT_COST = 12;

export function hashPassword(plain: string): Promise<string> {
  // bcrypt generates a random salt and stores it inside the hash.
  return bcrypt.hash(plain, BCRYPT_COST);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
