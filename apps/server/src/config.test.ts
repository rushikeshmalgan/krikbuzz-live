import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const validEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password',
  CORS_ORIGIN: 'http://localhost:3000',
};

type Env = Record<string, string | undefined>;

function withEnv(overrides: Env): Env {
  return { ...validEnv, ...overrides };
}

// Runs loadConfig and returns the ConfigError message, failing the test if it does not throw one.
function configErrorFor(env: Env): string {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.message;
    }
    throw error;
  }
  throw new Error('expected loadConfig to throw a ConfigError');
}

describe('loadConfig', () => {
  it('accepts a valid environment and returns typed values', () => {
    const config = loadConfig(validEnv);

    expect(config).toEqual({
      port: 4000,
      databaseUrl: 'postgres://user:pass@localhost:5432/krikbuzz',
      jwtSecret: 'test-secret-that-is-at-least-32-characters',
      admin: { email: 'admin@example.com', password: 'admin-password' },
      corsOrigins: ['http://localhost:3000'],
      trustProxyHops: 1,
      logProxyChain: false,
      authRateLimitMax: 120,
      simulator: { enabled: true, intervalMs: 2500, preMatchMs: 20_000, inningsBreakMs: 10_000 },
      llm: null,
      llmDailyBudget: 300,
      llmModerationDailyBudget: 300,
    });
  });

  it('reads PORT as a number', () => {
    expect(loadConfig(withEnv({ PORT: '5000' })).port).toBe(5000);
  });

  it('ignores variables it does not know about', () => {
    expect(() => loadConfig(withEnv({ PATH: '/usr/bin', SOMETHING_ELSE: 'x' }))).not.toThrow();
  });

  it('treats empty values as missing, like a copied .env.example', () => {
    expect(loadConfig(withEnv({ PORT: '', LLM_API_KEY: '' })).port).toBe(4000);
    expect(configErrorFor(withEnv({ JWT_SECRET: '' }))).toContain('JWT_SECRET');
  });

  it.each(['DATABASE_URL', 'JWT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'CORS_ORIGIN'])(
    'rejects a missing %s and names it',
    (name) => {
      expect(configErrorFor(withEnv({ [name]: undefined }))).toContain(name);
    },
  );

  it('reports every invalid variable at once', () => {
    const message = configErrorFor(withEnv({ DATABASE_URL: undefined, ADMIN_EMAIL: 'nope' }));

    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('ADMIN_EMAIL');
  });

  it.each([
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['PORT', '3.5'],
    ['DATABASE_URL', 'not a url'],
    ['DATABASE_URL', 'https://example.com/db'],
    ['JWT_SECRET', 'too-short'],
    ['ADMIN_EMAIL', 'not-an-email'],
    ['ADMIN_PASSWORD', 'short'],
    ['LLM_PROVIDER', 'openai'],
    ['TRUST_PROXY_HOPS', '-1'],
    ['TRUST_PROXY_HOPS', '1.5'],
    ['TRUST_PROXY_HOPS', '11'],
    ['LOG_PROXY_CHAIN', 'maybe'],
    ['AUTH_RATE_LIMIT_MAX', '0'],
    ['AUTH_RATE_LIMIT_MAX', 'ten'],
    ['SIM_INTERVAL_MS', '9'],
    ['SIM_INTERVAL_MS', '3001'],
    ['SIM_INTERVAL_MS', '2.5'],
    ['SIM_ENABLED', 'sometimes'],
    ['PRE_MATCH_MS', '-1'],
    ['PRE_MATCH_MS', '600001'],
    ['PRE_MATCH_MS', '1.5'],
    ['INNINGS_BREAK_MS', '-1'],
    ['INNINGS_BREAK_MS', '600001'],
    ['INNINGS_BREAK_MS', 'ten'],
    ['LLM_DAILY_BUDGET', '-1'],
    ['LLM_DAILY_BUDGET', 'ten'],
    ['LLM_DAILY_BUDGET', '2.5'],
    ['LLM_MODERATION_DAILY_BUDGET', '-1'],
    ['LLM_MODERATION_DAILY_BUDGET', 'ten'],
  ])('rejects an invalid %s (%s)', (name, value) => {
    expect(configErrorFor(withEnv({ [name]: value }))).toContain(name);
  });

  it('never prints secret values in the error message', () => {
    const message = configErrorFor(
      withEnv({ JWT_SECRET: 'tooShortSecret123', DATABASE_URL: 'mysql://root:hunter2@db/x' }),
    );

    expect(message).not.toContain('tooShortSecret123');
    expect(message).not.toContain('hunter2');
  });
});

describe('LLM settings', () => {
  it('starts without LLM_API_KEY, so the server can fall back to templates', () => {
    expect(loadConfig(validEnv).llm).toBeNull();
    expect(loadConfig(withEnv({ LLM_PROVIDER: 'groq', LLM_MODEL: 'some-model' })).llm).toBeNull();
  });

  it('returns the LLM settings when key, provider and model are all set', () => {
    const config = loadConfig(
      withEnv({ LLM_API_KEY: 'key-123', LLM_PROVIDER: 'gemini', LLM_MODEL: 'some-model' }),
    );

    expect(config.llm).toEqual({ provider: 'gemini', model: 'some-model', apiKey: 'key-123' });
  });

  it('requires LLM_PROVIDER and LLM_MODEL when LLM_API_KEY is set', () => {
    const message = configErrorFor(withEnv({ LLM_API_KEY: 'key-123' }));

    expect(message).toContain('LLM_PROVIDER');
    expect(message).toContain('LLM_MODEL');
  });

  it('reads LLM_DAILY_BUDGET (AI commentary calls per day); the default is 300', () => {
    expect(loadConfig(validEnv).llmDailyBudget).toBe(300);
    expect(loadConfig(withEnv({ LLM_DAILY_BUDGET: '50' })).llmDailyBudget).toBe(50);
    // 0 keeps every ball on its template line, even with a key.
    expect(loadConfig(withEnv({ LLM_DAILY_BUDGET: '0' })).llmDailyBudget).toBe(0);
  });

  it('reads LLM_MODERATION_DAILY_BUDGET (LLM chat checks per day) apart from commentary; the default is 300', () => {
    expect(loadConfig(validEnv).llmModerationDailyBudget).toBe(300);
    const config = loadConfig(
      withEnv({ LLM_MODERATION_DAILY_BUDGET: '40', LLM_DAILY_BUDGET: '7' }),
    );
    expect([config.llmModerationDailyBudget, config.llmDailyBudget]).toEqual([40, 7]);
    // 0: the word list alone decides, even with a key.
    expect(loadConfig(withEnv({ LLM_MODERATION_DAILY_BUDGET: '0' })).llmModerationDailyBudget).toBe(
      0,
    );
  });
});

describe('CORS_ORIGIN', () => {
  it('parses a single origin into a list', () => {
    expect(loadConfig(validEnv).corsOrigins).toEqual(['http://localhost:3000']);
  });

  it('parses a comma-separated allowlist and trims spaces', () => {
    const config = loadConfig(
      withEnv({ CORS_ORIGIN: 'http://localhost:3000, https://krikbuzz.vercel.app' }),
    );

    expect(config.corsOrigins).toEqual(['http://localhost:3000', 'https://krikbuzz.vercel.app']);
  });

  it('normalises a trailing slash, because browsers send origins without one', () => {
    const config = loadConfig(withEnv({ CORS_ORIGIN: 'https://krikbuzz.vercel.app/' }));

    expect(config.corsOrigins).toEqual(['https://krikbuzz.vercel.app']);
  });

  it.each([
    ['not a URL', 'localhost:3000'],
    ['a wildcard', '*'],
    ['a non-http scheme', 'ftp://example.com'],
    ['a path', 'https://example.com/app'],
    ['an empty entry from a stray comma', 'http://localhost:3000,'],
  ])('rejects %s', (_label, value) => {
    expect(configErrorFor(withEnv({ CORS_ORIGIN: value }))).toContain('CORS_ORIGIN');
  });
});

describe('deployment settings', () => {
  it('reads TRUST_PROXY_HOPS as the number of proxies in front of the server', () => {
    expect(loadConfig(withEnv({ TRUST_PROXY_HOPS: '2' })).trustProxyHops).toBe(2);
    expect(loadConfig(withEnv({ TRUST_PROXY_HOPS: '0' })).trustProxyHops).toBe(0);
  });

  it('reads LOG_PROXY_CHAIN as a boolean, off by default', () => {
    expect(loadConfig(withEnv({ LOG_PROXY_CHAIN: 'true' })).logProxyChain).toBe(true);
    expect(loadConfig(withEnv({ LOG_PROXY_CHAIN: '1' })).logProxyChain).toBe(true);
    expect(loadConfig(withEnv({ LOG_PROXY_CHAIN: 'false' })).logProxyChain).toBe(false);
  });

  it('reads AUTH_RATE_LIMIT_MAX; the default is 120 (the brief requires no auth limit)', () => {
    expect(loadConfig(withEnv({ AUTH_RATE_LIMIT_MAX: '10' })).authRateLimitMax).toBe(10);
    expect(loadConfig(validEnv).authRateLimitMax).toBe(120);
  });

  it('reads SIM_INTERVAL_MS (10 to 3000; the brief wants a ball at least every 3 s)', () => {
    expect(loadConfig(withEnv({ SIM_INTERVAL_MS: '20' })).simulator.intervalMs).toBe(20);
    expect(loadConfig(withEnv({ SIM_INTERVAL_MS: '3000' })).simulator.intervalMs).toBe(3000);
  });

  it('reads SIM_ENABLED as a boolean, on by default (tests turn it off)', () => {
    expect(loadConfig(withEnv({ SIM_ENABLED: 'false' })).simulator.enabled).toBe(false);
    expect(loadConfig(validEnv).simulator.enabled).toBe(true);
  });

  it('reads PRE_MATCH_MS and INNINGS_BREAK_MS (0 to 600000; 0 = no break)', () => {
    const config = loadConfig(withEnv({ PRE_MATCH_MS: '0', INNINGS_BREAK_MS: '600000' }));

    expect(config.simulator).toMatchObject({ preMatchMs: 0, inningsBreakMs: 600_000 });
  });
});
