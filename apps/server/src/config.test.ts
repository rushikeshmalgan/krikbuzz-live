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
      llm: null,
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
