import bcrypt from 'bcrypt';

// 2^10 rounds. Cost 12 took about 0.4 s per hash even on a laptop, and a small free
// host has a fraction of that CPU, so 50 fans signing up and logging in would queue
// for many seconds. 10 is 4x faster and still the long-standing common default.
// Older hashes keep working: each bcrypt hash stores its own cost, and compare reads it.
export const BCRYPT_COST = 10;

export function hashPassword(plain: string): Promise<string> {
  // bcrypt generates a random salt and stores it inside the hash.
  return bcrypt.hash(plain, BCRYPT_COST);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
