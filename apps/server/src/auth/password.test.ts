// Password hashing: cost 10 for new hashes (fast enough on a small free host), while
// hashes made earlier at cost 12 (the seeded admin) must keep working.
import bcrypt from 'bcrypt';
import { describe, expect, it } from 'vitest';
import { BCRYPT_COST, hashPassword, verifyPassword } from './password.js';
import { getDummyHash } from './users.js';

// "$2b$10$..." -> 10. The cost is stored inside every bcrypt hash.
function costOf(hash: string): number {
  return bcrypt.getRounds(hash);
}

describe('hashPassword', () => {
  it('uses cost 10', async () => {
    expect(BCRYPT_COST).toBe(10);
    expect(costOf(await hashPassword('correct-horse'))).toBe(10);
  });
});

describe('verifyPassword', () => {
  it('still accepts a hash made at cost 12, because bcrypt reads the cost from the hash', async () => {
    const oldHash = await bcrypt.hash('correct-horse', 12);

    expect(await verifyPassword('correct-horse', oldHash)).toBe(true);
    expect(await verifyPassword('wrong-horse', oldHash)).toBe(false);
  });
});

describe('dummy hash for unknown emails', () => {
  it('has the same cost as real hashes, so login timing does not reveal which emails exist', async () => {
    expect(costOf(await getDummyHash())).toBe(costOf(await hashPassword('anything-long')));
  });
});
