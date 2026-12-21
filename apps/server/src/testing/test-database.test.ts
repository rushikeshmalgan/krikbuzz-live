import { describe, expect, it } from 'vitest';
import { assertSafeTestDatabaseUrl } from './test-database.js';

const TEST_URL = 'postgres://postgres:pw@localhost:5432/krikbuzz_test';

describe('assertSafeTestDatabaseUrl', () => {
  it('accepts a database whose name ends in _test', () => {
    expect(() => assertSafeTestDatabaseUrl(TEST_URL, undefined)).not.toThrow();
  });

  it('refuses a database whose name does not end in _test', () => {
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://postgres:pw@localhost:5432/krikbuzz', undefined),
    ).toThrow(/_test/);
  });

  it('refuses the main DATABASE_URL even if its name ends in _test', () => {
    expect(() => assertSafeTestDatabaseUrl(TEST_URL, TEST_URL)).toThrow(/DATABASE_URL/);
  });

  it('refuses a remote host even if the name ends in _test (tests never run against Supabase)', () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgresql://postgres.ref:pw@aws-0-eu-west-1.pooler.supabase.com:5432/krikbuzz_test',
        undefined,
      ),
    ).toThrow(/local/);
  });

  it('accepts the IPv4 and IPv6 loopback addresses', () => {
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://postgres:pw@127.0.0.1:5432/krikbuzz_test', undefined),
    ).not.toThrow();
    expect(() =>
      assertSafeTestDatabaseUrl('postgres://postgres:pw@[::1]:5432/krikbuzz_test', undefined),
    ).not.toThrow();
  });

  it('refuses something that is not a URL', () => {
    expect(() => assertSafeTestDatabaseUrl('krikbuzz_test', undefined)).toThrow();
  });
});
