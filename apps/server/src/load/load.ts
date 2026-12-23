// WebSocket load test (T-008): N clients connect to one URL and record when each ball
// arrives. The report gives, for every ball, the max delay from its createdAt to receipt
// across all clients, and names any client that missed a ball. Run by scripts/load-ws.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';

// FR-RT-03: every fan sees a ball within 1 s.
export const MAX_DELAY_LIMIT_MS = 1000;
const DEFAULT_CLIENTS = 50;
const MAX_CLIENTS = 1000;
const DEFAULT_DURATION_S = 30;
const MAX_DURATION_S = 3600;

export interface LoadOptions {
  // A ws:// or wss:// URL with the query, e.g. wss://host/ws?matchId=demo
  url: string;
  clients: number;
  // How long balls are measured.
  durationMs: number;
  // The longest wait for every client's first ball (see runLoadTest) before measuring.
  joinTimeoutMs?: number;
  // After the measured window, keep listening this long for late copies of its balls.
  graceMs?: number;
  connectTimeoutMs?: number;
}

export interface Receipt {
  seq: number;
  // Date.now() on this machine when the message arrived.
  receivedAt: number;
  // receivedAt minus the ball's createdAt (set by the database's clock).
  delayMs: number;
}

export interface ClientResult {
  id: number;
  connected: boolean;
  connectError?: string;
  // Set when the server ended the connection before the test did.
  closedEarly?: string;
  // Ball messages in arrival order.
  receipts: Receipt[];
}

export interface BallStats {
  seq: number;
  receivedBy: number;
  // null when no client received the ball.
  maxDelayMs: number | null;
  // Time between the first and the last client receiving it.
  spreadMs: number | null;
}

export interface LoadReport {
  clients: number;
  connected: number;
  balls: BallStats[];
  delay: { count: number; p50: number; p95: number; max: number } | null;
  missed: { client: number; seqs: number[] }[];
  // Clients that got a ball twice or out of order.
  disordered: number[];
  connectFailures: { client: number; error: string }[];
  closedEarly: { client: number; detail: string }[];
  maxDelayLimitMs: number;
  passed: boolean;
}

const USAGE =
  'Usage: load-ws <ws-url> [clients] [--duration <seconds>]\n' +
  '  e.g. load-ws wss://krikbuzz-api.onrender.com/ws?matchId=demo 50 --duration 30';

function usageError(problem: string): Error {
  return new Error(`${problem}\n${USAGE}`);
}

export function parseLoadArgs(argv: string[]): Pick<LoadOptions, 'url' | 'clients' | 'durationMs'> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { duration: { type: 'string' } },
    });
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : 'Invalid arguments');
  }

  const [rawUrl, rawClients, ...extra] = parsed.positionals;
  const url = URL.parse(rawUrl ?? '');
  if (url === null || (url.protocol !== 'ws:' && url.protocol !== 'wss:') || extra.length > 0) {
    throw usageError('Give one ws:// or wss:// URL, like wss://host/ws?matchId=demo.');
  }
  const clients = rawClients === undefined ? DEFAULT_CLIENTS : Number(rawClients);
  if (!Number.isInteger(clients) || clients < 1 || clients > MAX_CLIENTS) {
    throw usageError(`clients must be an integer from 1 to ${MAX_CLIENTS}.`);
  }
  const seconds = Number(parsed.values.duration ?? DEFAULT_DURATION_S);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_DURATION_S) {
    throw usageError(`--duration must be a number of seconds above 0, up to ${MAX_DURATION_S}.`);
  }
  return { url: url.href, clients, durationMs: Math.round(seconds * 1000) };
}

// Nearest-rank percentile of values sorted ascending (not empty).
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
}

// Which balls count: those first received (by any client) inside the window. Seqs go up by
// one per ball, so every seq between the first and last of them was broadcast in the
// window too, even one that no client received.
export function analyse(
  clients: ClientResult[],
  window: { from: number; to: number },
  maxDelayLimitMs = MAX_DELAY_LIMIT_MS,
): LoadReport {
  const connected = clients.filter((client) => client.connected);

  const firstSeen = new Map<number, number>();
  for (const client of connected) {
    for (const receipt of client.receipts) {
      const seen = firstSeen.get(receipt.seq);
      if (seen === undefined || receipt.receivedAt < seen) {
        firstSeen.set(receipt.seq, receipt.receivedAt);
      }
    }
  }
  const measured = [...firstSeen]
    .filter(([, receivedAt]) => receivedAt >= window.from && receivedAt <= window.to)
    .map(([seq]) => seq);

  const seqs: number[] = [];
  if (measured.length > 0) {
    for (let seq = Math.min(...measured); seq <= Math.max(...measured); seq += 1) {
      seqs.push(seq);
    }
  }
  const first = seqs[0] ?? 0;
  const last = seqs.at(-1) ?? -1;

  const balls: BallStats[] = seqs.map((seq) => {
    const receipts = connected.flatMap((client) => {
      const receipt = client.receipts.find((each) => each.seq === seq);
      return receipt === undefined ? [] : [receipt];
    });
    if (receipts.length === 0) {
      return { seq, receivedBy: 0, maxDelayMs: null, spreadMs: null };
    }
    const times = receipts.map((receipt) => receipt.receivedAt);
    return {
      seq,
      receivedBy: receipts.length,
      maxDelayMs: Math.max(...receipts.map((receipt) => receipt.delayMs)),
      spreadMs: Math.max(...times) - Math.min(...times),
    };
  });

  const missed: LoadReport['missed'] = [];
  const disordered: number[] = [];
  const delays: number[] = [];
  for (const client of connected) {
    const inRange = client.receipts.filter((each) => each.seq >= first && each.seq <= last);
    // In order means each seq is higher than the one before: no repeat, no step back.
    if (inRange.some((each, i) => i > 0 && each.seq <= (inRange[i - 1]?.seq ?? -Infinity))) {
      disordered.push(client.id);
    }
    const have = new Set(inRange.map((each) => each.seq));
    const missing = seqs.filter((seq) => !have.has(seq));
    if (missing.length > 0) {
      missed.push({ client: client.id, seqs: missing });
    }
    // One delay per ball per client: the first copy if it came twice.
    for (const seq of have) {
      const receipt = inRange.find((each) => each.seq === seq);
      if (receipt !== undefined) {
        delays.push(receipt.delayMs);
      }
    }
  }

  delays.sort((a, b) => a - b);
  const delay =
    delays.length === 0
      ? null
      : {
          count: delays.length,
          p50: percentile(delays, 50),
          p95: percentile(delays, 95),
          max: delays.at(-1) ?? Number.NaN,
        };

  const connectFailures = clients
    .filter((client) => !client.connected)
    .map((client) => ({ client: client.id, error: client.connectError ?? 'did not connect' }));
  const closedEarly = connected.flatMap((client) =>
    client.closedEarly === undefined ? [] : [{ client: client.id, detail: client.closedEarly }],
  );

  return {
    clients: clients.length,
    connected: connected.length,
    balls,
    delay,
    missed,
    disordered,
    connectFailures,
    closedEarly,
    maxDelayLimitMs,
    passed:
      connectFailures.length === 0 &&
      closedEarly.length === 0 &&
      missed.length === 0 &&
      disordered.length === 0 &&
      delay !== null &&
      delay.max < maxDelayLimitMs,
  };
}

function list(items: string[]): string {
  return items.length === 0 ? 'none' : items.join('; ');
}

export function formatReport(report: LoadReport): string[] {
  const lines = [
    'Per ball (delay = arrival time here minus createdAt from the database clock, so clock',
    'skew between the two machines adds to it or hides some of it):',
  ];
  for (const ball of report.balls) {
    lines.push(
      ball.maxDelayMs === null
        ? `  seq ${ball.seq}: 0/${report.connected} clients`
        : `  seq ${ball.seq}: ${ball.receivedBy}/${report.connected} clients, ` +
            `max delay ${ball.maxDelayMs} ms, spread ${ball.spreadMs ?? 0} ms`,
    );
  }

  const first = report.balls[0];
  const last = report.balls.at(-1);
  lines.push(`Clients: ${report.connected} connected of ${report.clients}`);
  lines.push(
    first === undefined || last === undefined
      ? 'Balls: none in the measured window'
      : `Balls: ${report.balls.length} (seq ${first.seq} to ${last.seq})`,
  );
  if (report.delay !== null) {
    const { count, p50, p95, max } = report.delay;
    lines.push(`Delay over ${count} receipts: p50 ${p50} ms, p95 ${p95} ms, max ${max} ms`);
  }
  lines.push(
    `Missed: ${list(report.missed.map((each) => `client ${each.client} (seq ${each.seqs.join(', ')})`))}`,
  );
  lines.push(
    `Out of order or repeated: ${list(report.disordered.map((client) => `client ${client}`))}`,
  );
  lines.push(
    `Connect failures: ${list(report.connectFailures.map((each) => `client ${each.client}: ${each.error}`))}`,
  );
  lines.push(
    `Closed early: ${list(report.closedEarly.map((each) => `client ${each.client}: ${each.detail}`))}`,
  );

  if (report.passed && report.delay !== null) {
    lines.push(
      `PASS: every client got every ball in order; max delay ${report.delay.max} ms ` +
        `(limit ${report.maxDelayLimitMs} ms)`,
    );
    return lines;
  }
  const reasons: string[] = [];
  if (report.connectFailures.length > 0) {
    reasons.push(`${report.connectFailures.length} client(s) could not connect`);
  }
  if (report.closedEarly.length > 0) {
    reasons.push(`${report.closedEarly.length} client(s) closed early`);
  }
  if (report.missed.length > 0) {
    reasons.push(`${report.missed.length} client(s) missed balls`);
  }
  if (report.disordered.length > 0) {
    reasons.push(`${report.disordered.length} client(s) got balls twice or out of order`);
  }
  if (report.delay === null) {
    reasons.push('no ball arrived in the measured window (is the simulator running?)');
  } else if (report.delay.max >= report.maxDelayLimitMs) {
    reasons.push(`max delay ${report.delay.max} ms >= ${report.maxDelayLimitMs} ms`);
  }
  lines.push(`FAIL: ${reasons.join('; ')}`);
  return lines;
}

// A ball message's seq and createdAt (ms); null for anything else (other message types).
function parseBall(data: WebSocket.RawData): { seq: number; createdAt: number } | null {
  if (!Buffer.isBuffer(data)) {
    return null;
  }
  let message: unknown;
  try {
    message = JSON.parse(data.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) {
    return null;
  }
  const { type, seq, createdAt } = message as Record<string, unknown>;
  if (type !== 'ball' || typeof seq !== 'number' || typeof createdAt !== 'string') {
    return null;
  }
  const created = Date.parse(createdAt);
  return Number.isNaN(created) ? null : { seq, createdAt: created };
}

export async function runLoadTest(
  options: LoadOptions,
  progress: (line: string) => void = () => undefined,
): Promise<LoadReport> {
  const { url, clients: count, durationMs } = options;
  const joinTimeoutMs = options.joinTimeoutMs ?? 15_000;
  const graceMs = options.graceMs ?? 2000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;

  const results: ClientResult[] = [];
  const sockets: WebSocket[] = [];
  // Set when the test closes the sockets itself, so those closes are not reported.
  let finished = false;

  progress(`Connecting ${count} clients to ${url} ...`);
  const connecting = Array.from({ length: count }, (_, index) => {
    const result: ClientResult = { id: index + 1, connected: false, receipts: [] };
    results.push(result);
    return new Promise<void>((resolve) => {
      const ws = new WebSocket(url, { handshakeTimeout: connectTimeoutMs });
      sockets.push(ws);
      ws.on('message', (data, isBinary) => {
        const receivedAt = Date.now();
        const ball = isBinary ? null : parseBall(data);
        if (ball !== null) {
          result.receipts.push({ seq: ball.seq, receivedAt, delayMs: receivedAt - ball.createdAt });
        }
      });
      ws.once('open', () => {
        result.connected = true;
        resolve();
      });
      ws.on('error', (error) => {
        if (!result.connected) {
          result.connectError ??= error.message;
        }
        resolve();
      });
      ws.once('close', (code, reason) => {
        if (result.connected && !finished) {
          result.closedEarly = `code ${code}${reason.length > 0 ? ` (${reason.toString()})` : ''}`;
        }
        resolve();
      });
    });
  });
  await Promise.all(connecting);

  // The server adds a fan to its room only after the match check, a moment after the
  // handshake. A client that has received a ball is surely in the room, so once every
  // client has one, every later ball must reach every client: the window starts there.
  // A client that gets no ball before joinTimeoutMs is measured anyway (it will miss balls).
  const connected = results.filter((result) => result.connected).length;
  progress(`${connected}/${count} connected; waiting for each client's first ball ...`);
  const joinDeadline = Date.now() + joinTimeoutMs;
  const waiting = (result: ClientResult): boolean =>
    result.connected && result.closedEarly === undefined && result.receipts.length === 0;
  while (results.some(waiting) && Date.now() < joinDeadline) {
    await sleep(20);
  }

  const from = Date.now();
  const window = { from, to: from + durationMs };
  progress(`Measuring for ${durationMs / 1000} s ...`);
  await sleep(durationMs + graceMs);

  finished = true;
  for (const ws of sockets) {
    ws.terminate();
  }
  return analyse(results, window);
}
