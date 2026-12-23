// Smoke check for a running deploy: health, signup, login, duplicate signup, WebSocket,
// and optionally CORS and the auth rate limit. It creates one throwaway fan account
// (smoke+<time>@example.com). The generated password and the tokens are never printed.
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';

export interface SmokeOptions {
  baseUrl: string;
  // A web origin that must pass the CORS preflight (the Vercel URL).
  origin?: string;
  // The expected AUTH_RATE_LIMIT_MAX: turns on the rate-limit and spoofing checks.
  rateLimit?: number;
  // How long each WebSocket must stay open to pass (default WS_HOLD_MS).
  wsHoldMs?: number;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

// signup + login + duplicate signup: the auth requests made before the rate-limit check.
const BASIC_AUTH_REQUESTS = 3;
// The server's window is 60 s; finish well inside it or the count is meaningless.
const WINDOW_BUDGET_MS = 55_000;
const WS_TIMEOUT_MS = 15_000;
// The server checks the match after the upgrade, so a missing match first opens, then
// closes with 4004 a moment later: a socket must stay open this long to pass.
const WS_HOLD_MS = 2_000;
// A documentation-only address (RFC 5737): never a real client.
const SPOOFED_IP = '203.0.113.250';

const USAGE =
  'Usage: smoke <base-url> [--origin <web-origin>] [--rate-limit <expected-limit>]\n' +
  '  e.g. smoke https://krikbuzz-api.onrender.com --origin https://krikbuzz.vercel.app --rate-limit 120';

function usageError(problem: string): Error {
  return new Error(`${problem}\n${USAGE}`);
}

export function parseSmokeArgs(argv: string[]): SmokeOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { origin: { type: 'string' }, 'rate-limit': { type: 'string' } },
    });
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : 'Invalid arguments');
  }

  const [rawUrl, ...extra] = parsed.positionals;
  const url = URL.parse(rawUrl ?? '');
  const isHttp = url?.protocol === 'http:' || url?.protocol === 'https:';
  if (url === null || !isHttp || url.pathname !== '/' || extra.length > 0) {
    throw usageError('Give one base URL like https://host (no path).');
  }

  const options: SmokeOptions = { baseUrl: url.origin };
  if (parsed.values.origin !== undefined) {
    options.origin = parsed.values.origin;
  }
  const rawLimit = parsed.values['rate-limit'];
  if (rawLimit !== undefined) {
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit <= BASIC_AUTH_REQUESTS) {
      throw usageError(`--rate-limit must be an integer above ${BASIC_AUTH_REQUESTS}.`);
    }
    options.rateLimit = limit;
  }
  return options;
}

interface Reply {
  status: number;
  body: unknown;
  headers: Headers;
  ms: number;
}

async function send(
  baseUrl: string,
  method: 'GET' | 'POST' | 'OPTIONS',
  path: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const started = Date.now();
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON (e.g. an empty 204): keep the text.
  }
  return {
    status: response.status,
    body: parsed,
    headers: response.headers,
    ms: Date.now() - started,
  };
}

function hasToken(body: unknown): boolean {
  return (
    typeof body === 'object' && body !== null && 'token' in body && typeof body.token === 'string'
  );
}

function errorCode(body: unknown): string | undefined {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const error = body.error;
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return String(error.code);
    }
  }
  return undefined;
}

interface SocketCheck {
  ok: boolean;
  detail: string;
}

// Passes only if the socket opens and is still open holdMs later. Settles once: events
// after that (the close that follows our own close, an error after a refusal) are ignored.
function checkWebSocket(url: string, holdMs: number, origin?: string): Promise<SocketCheck> {
  return new Promise((resolve) => {
    const started = Date.now();
    let openedMs: number | undefined;
    let settled = false;
    const ws = new WebSocket(url, origin === undefined ? {} : { origin });
    const finish = (ok: boolean, detail: string): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok, detail });
      }
    };
    let timer = setTimeout(() => {
      finish(false, `no answer within ${WS_TIMEOUT_MS / 1000} s`);
      ws.terminate();
    }, WS_TIMEOUT_MS);

    ws.on('open', () => {
      openedMs = Date.now() - started;
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(true, `opened in ${openedMs} ms, still open after ${holdMs / 1000} s`);
        ws.close();
      }, holdMs);
    });
    ws.on('close', (code, reason) => {
      const closed = `closed with code ${code}${reason.length > 0 ? ` (${reason.toString()})` : ''}`;
      finish(false, openedMs === undefined ? closed : `opened in ${openedMs} ms, then ${closed}`);
    });
    ws.on('unexpected-response', (_request, response) => {
      finish(false, `refused with HTTP ${response.statusCode ?? '?'}`);
      ws.terminate();
    });
    ws.on('error', (error) => {
      finish(false, `error: ${error.message}`);
    });
  });
}

export async function runSmoke(
  options: SmokeOptions,
  report: (result: CheckResult) => void = () => undefined,
): Promise<CheckResult[]> {
  const { baseUrl } = options;
  const results: CheckResult[] = [];
  const check = (name: string, ok: boolean, detail: string): void => {
    const result = { name, ok, detail };
    results.push(result);
    report(result);
  };

  // The first request may wake a sleeping free instance, which can take about a minute.
  const health = await send(baseUrl, 'GET', '/api/health');
  const healthOk =
    health.status === 200 && JSON.stringify(health.body) === JSON.stringify({ status: 'ok' });
  check('health', healthOk, `HTTP ${health.status} in ${health.ms} ms`);

  const email = `smoke+${Date.now()}@example.com`;
  const secret = randomBytes(12).toString('hex');
  const firstAuthAt = Date.now();

  const signup = await send(baseUrl, 'POST', '/api/auth/signup', {
    body: { email, password: secret, name: 'Smoke Test' },
  });
  check(
    'signup',
    signup.status === 201 && hasToken(signup.body),
    `HTTP ${signup.status} in ${signup.ms} ms (${email})`,
  );

  const login = await send(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password: secret },
  });
  check(
    'login',
    login.status === 200 && hasToken(login.body),
    `HTTP ${login.status} in ${login.ms} ms`,
  );

  const duplicate = await send(baseUrl, 'POST', '/api/auth/signup', {
    body: { email: email.toUpperCase(), password: secret, name: 'Smoke Test' },
  });
  const duplicateCode = errorCode(duplicate.body);
  check(
    'duplicate signup',
    duplicate.status === 409 && duplicateCode === 'EMAIL_TAKEN',
    `HTTP ${duplicate.status} ${duplicateCode ?? ''}`.trim(),
  );

  // Both at once, so the holds overlap: less time out of the rate-limit window.
  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws?matchId=demo&since=0`;
  const holdMs = options.wsHoldMs ?? WS_HOLD_MS;
  const [plain, foreign] = await Promise.all([
    checkWebSocket(wsUrl, holdMs),
    checkWebSocket(wsUrl, holdMs, 'https://unknown.example'),
  ]);
  check('websocket, no Origin', plain.ok, plain.detail);
  check('websocket, unknown Origin', foreign.ok, foreign.detail);

  if (options.origin !== undefined) {
    const preflight = await send(baseUrl, 'OPTIONS', '/api/auth/login', {
      headers: {
        origin: options.origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type, authorization',
      },
    });
    const allowed = preflight.headers.get('access-control-allow-origin');
    check(
      'CORS preflight',
      preflight.status === 204 && allowed === options.origin,
      `HTTP ${preflight.status}, Access-Control-Allow-Origin: ${allowed ?? '(none)'}`,
    );
  }

  if (options.rateLimit !== undefined) {
    await checkRateLimit(baseUrl, options.rateLimit, firstAuthAt, check);
  }

  return results;
}

// Uses up the rest of the limit with empty login bodies. The limiter runs before
// validation, so they count like real logins but answer 400 at once, with no bcrypt
// work (wrong-password logins take long enough on a small instance to overrun 60 s).
async function checkRateLimit(
  baseUrl: string,
  limit: number,
  firstAuthAt: number,
  check: (name: string, ok: boolean, detail: string) => void,
): Promise<void> {
  for (let sent = BASIC_AUTH_REQUESTS; sent < limit; sent += 1) {
    const reply = await send(baseUrl, 'POST', '/api/auth/login', { body: {} });
    if (reply.status !== 400) {
      const hint =
        reply.status === 429
          ? ' (limit lower than expected, or an earlier run is still in the window: wait 60 s)'
          : '';
      check('rate limit', false, `request ${sent + 1} of ${limit} got HTTP ${reply.status}${hint}`);
      return;
    }
  }

  const over = await send(baseUrl, 'POST', '/api/auth/login', { body: {} });
  const retryAfter = Number(over.headers.get('retry-after'));
  const elapsed = Date.now() - firstAuthAt;
  if (elapsed > WINDOW_BUDGET_MS) {
    check(
      'rate limit',
      false,
      `took ${Math.round(elapsed / 1000)} s, past the 60 s window: inconclusive`,
    );
  } else {
    check(
      'rate limit',
      over.status === 429 && retryAfter >= 1,
      `request ${limit + 1} got HTTP ${over.status}, Retry-After ${over.headers.get('retry-after') ?? '(none)'}`,
    );
  }

  // Same client, but pretending to be someone else. Still limited (429) = the server
  // takes the IP its proxies saw; anything else = a client can dodge the limit.
  const spoofed = await send(baseUrl, 'POST', '/api/auth/login', {
    body: {},
    headers: { 'x-forwarded-for': SPOOFED_IP },
  });
  check(
    'rate limit, spoofed X-Forwarded-For',
    spoofed.status === 429,
    spoofed.status === 429
      ? 'still HTTP 429: not spoofable'
      : `HTTP ${spoofed.status}: SPOOFABLE, check TRUST_PROXY_HOPS`,
  );
}
