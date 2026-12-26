import { z } from 'zod';
import type { Breaks } from './sim/breaks.js';

export interface LlmConfig {
  provider: 'groq' | 'gemini';
  model: string;
  apiKey: string;
}

export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  admin: { email: string; password: string };
  corsOrigins: string[];
  // How many proxies sit in front of the server (Render: measured at deploy time).
  // Express then takes the client IP from that many hops back in X-Forwarded-For.
  trustProxyHops: number;
  // Temporary deploy diagnostic: logs how many X-Forwarded-For entries auth requests carry.
  logProxyChain: boolean;
  // Signup + login requests allowed per IP per minute.
  authRateLimitMax: number;
  // The demo match's ball loop. Off in tests, which drive the simulator themselves. The two
  // breaks (sim/breaks.ts): after a cycle's result before the new cycle's first ball, and
  // after innings 1 before innings 2. GET /api/matches uses them too, for resumesAt.
  simulator: { enabled: boolean; intervalMs: number } & Breaks;
  // null means "no LLM configured": AI features use their template fallbacks.
  llm: LlmConfig | null;
  // One LLM limit for AI commentary, Ask and the chat check together (ai/limiter.ts): calls in
  // any 60 s, and calls per day (Los Angeles time, Gemini's quota day). Commentary may use at
  // most 70% of each. 0 means no calls.
  llmMaxPerMinute: number;
  llmDailyBudget: number;
}

// Thrown when the environment is invalid. The message names each bad variable
// and says what is wrong, but never repeats the value (it may be a secret).
export class ConfigError extends Error {
  override name = 'ConfigError';
}

// Turns "https://example.com/" into "https://example.com".
// Returns null if the entry is not a bare http(s) origin (no path, query, hash or credentials).
function toOrigin(entry: string): string | null {
  const url = URL.parse(entry);
  if (url === null) {
    return null;
  }
  const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
  const isBareOrigin =
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === '';
  return isHttp && isBareOrigin ? url.origin : null;
}

const originList = z.string().transform((raw, ctx) => {
  const origins: string[] = [];
  for (const entry of raw.split(',').map((part) => part.trim())) {
    const origin = toOrigin(entry);
    if (origin === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'each comma-separated entry must be an origin like https://example.com',
      });
      return z.NEVER;
    }
    origins.push(origin);
  }
  return origins;
});

const breakMs = z.coerce.number().int().min(0).max(600_000);

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.url({
      protocol: /^postgres(ql)?$/,
      error: 'must be a postgres:// or postgresql:// URL',
    }),
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ADMIN_EMAIL: z.email('must be an email address'),
    ADMIN_PASSWORD: z.string().min(8, 'must be at least 8 characters'),
    CORS_ORIGIN: originList,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
    LOG_PROXY_CHAIN: z.stringbool().default(false),
    // 120, not 10: the brief requires no auth limit, and its test suite may create many
    // users from one machine. A forgotten variable on a new host must not fail those tests.
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(120),
    // At least one ball every 3 s (brief); as low as 10 ms so tests can run fast loops.
    SIM_INTERVAL_MS: z.coerce.number().int().min(10).max(3000).default(2500),
    SIM_ENABLED: z.stringbool().default(true),
    // Breaks without balls (24 Dec). 0 = none; at most 10 minutes. None by default since
    // 25 Dec (20 s and 10 s before): the brief asks for a ball at least every 3 s, with no
    // exception for breaks. A deployment can still set them.
    PRE_MATCH_MS: breakMs.default(0),
    INNINGS_BREAK_MS: breakMs.default(0),
    LLM_PROVIDER: z.enum(['groq', 'gemini']).optional(),
    LLM_MODEL: z.string().optional(),
    LLM_API_KEY: z.string().optional(),
    // The defaults fit a free quota (Groq: 10 calls a minute, 100 a day per model).
    LLM_MAX_PER_MINUTE: z.coerce.number().int().min(0).default(8),
    LLM_DAILY_BUDGET: z.coerce.number().int().min(0).default(100),
  })
  .superRefine((env, ctx) => {
    // The key alone is not enough to call an LLM: we also need to know which one.
    if (env.LLM_API_KEY === undefined) {
      return;
    }
    if (env.LLM_PROVIDER === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['LLM_PROVIDER'],
        message: 'required when LLM_API_KEY is set',
      });
    }
    if (env.LLM_MODEL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['LLM_MODEL'],
        message: 'required when LLM_API_KEY is set',
      });
    }
  });

// An empty value (e.g. "JWT_SECRET=" copied from .env.example) counts as not set.
function dropEmptyValues(env: Record<string, string | undefined>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== '') {
      cleaned[name] = value.trim();
    }
  }
  return cleaned;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = envSchema.safeParse(dropEmptyValues(env));
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new ConfigError(`Invalid environment variables:\n${problems.join('\n')}`);
  }

  const parsed = result.data;
  const llm =
    parsed.LLM_API_KEY !== undefined &&
    parsed.LLM_PROVIDER !== undefined &&
    parsed.LLM_MODEL !== undefined
      ? { provider: parsed.LLM_PROVIDER, model: parsed.LLM_MODEL, apiKey: parsed.LLM_API_KEY }
      : null;

  return {
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    jwtSecret: parsed.JWT_SECRET,
    admin: { email: parsed.ADMIN_EMAIL, password: parsed.ADMIN_PASSWORD },
    corsOrigins: parsed.CORS_ORIGIN,
    trustProxyHops: parsed.TRUST_PROXY_HOPS,
    logProxyChain: parsed.LOG_PROXY_CHAIN,
    authRateLimitMax: parsed.AUTH_RATE_LIMIT_MAX,
    simulator: {
      enabled: parsed.SIM_ENABLED,
      intervalMs: parsed.SIM_INTERVAL_MS,
      preMatchMs: parsed.PRE_MATCH_MS,
      inningsBreakMs: parsed.INNINGS_BREAK_MS,
    },
    llm,
    llmMaxPerMinute: parsed.LLM_MAX_PER_MINUTE,
    llmDailyBudget: parsed.LLM_DAILY_BUDGET,
  };
}
