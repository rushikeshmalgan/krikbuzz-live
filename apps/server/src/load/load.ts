// WebSocket load test (T-008): N clients connect to one URL and record when each ball
// arrives. For every ball the report splits the delay into the server's share (createdAt to
// sentAt, both on the server's clock) and the network's (sentAt to arrival here, with this
// machine's clock offset removed), and it names any client that missed a ball.
// Run by scripts/load-ws.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';

// FR-RT-03: every fan sees a ball within 1 s.
export const MAX_DELAY_LIMIT_MS = 1000;
const DEFAULT_CLIENTS = 50;
const MAX_CLIENTS = 1000;
const DEFAULT_DURATION_S = 30;
const MAX_DURATION_S = 3600;
// Each client pings this often (one ping at a time) for the clock estimate.
const PING_EVERY_MS = 2000;
// The longest wait for every client's first ball. Longer than a 20 s break between balls
// (PRE_MATCH_MS: the default until 25 Dec, now none; a deployment can still set it) plus a
// ball interval, so a test that starts in a break still waits for its first ball instead of
// measuring clients that haven't joined the room yet.
export const DEFAULT_JOIN_TIMEOUT_MS = 30_000;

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
  // From the message, both on the server's clock (ms): when the ball was bowled, and when
  // the server sent it (null from a server older than sentAt).
  createdAt: number;
  sentAt: number | null;
}

export interface ClientResult {
  id: number;
  connected: boolean;
  connectError?: string;
  // Set when the server ended the connection before the test did.
  closedEarly?: string;
  // Ball messages in arrival order.
  receipts: Receipt[];
  // Round trips of this client's WebSocket pings (ms, timed on this machine only).
  pingsMs: number[];
}

export interface Stats {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

// This machine's clock minus the server's. The server's clock can't be read from here, so
// the estimate assumes the fastest ball took half the fastest ping's round trip (the same
// connection, so the same path, as NTP assumes): whatever else its arrival shows is offset.
export interface ClockEstimate {
  // Positive: this machine's clock is ahead of the server's.
  offsetMs: number;
  minRttMs: number;
  // The fastest ball's arrival here minus its sentAt, offset still included.
  fastestBallMs: number;
}

export interface BallStats {
  seq: number;
  receivedBy: number;
  // createdAt to sentAt, on the server's clock; null when no copy had a sentAt.
  serverMs: number | null;
  // The slowest client's sentAt to arrival, and createdAt to arrival, offset removed;
  // null when no client received the ball or the offset is unknown.
  maxNetworkMs: number | null;
  maxDelayMs: number | null;
  // Time between the first and the last client receiving it.
  spreadMs: number | null;
}

export interface LoadReport {
  clients: number;
  connected: number;
  balls: BallStats[];
  clock: ClockEstimate | null;
  // createdAt to sentAt, one per ball.
  server: Stats | null;
  // sentAt to arrival, one per receipt, offset removed.
  network: Stats | null;
  // createdAt to arrival, one per receipt, offset removed: the 1 s limit applies to this.
  delay: Stats | null;
  // Receipts whose message had no sentAt.
  withoutSentAt: number;
  missed: { client: number; seqs: number[] }[];
  // Clients that got a ball twice or out of order.
  disordered: number[];
  connectFailures: { client: number; error: string }[];
  closedEarly: { client: number; detail: string }[];
  maxDelayLimitMs: number;
  // The longest time between two measured balls (their createdAt, on the server's clock): a
  // break shows here. A break is never a missed ball: seqs stay consecutive across it.
  longestGap: { fromSeq: number; toSeq: number; ms: number } | null;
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

function stats(values: number[]): Stats | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted.at(-1) ?? Number.NaN,
  };
}

function maxOrNull(values: number[]): number | null {
  return values.length === 0 ? null : Math.max(...values);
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

  // One receipt per client per measured ball: the first copy if it came twice.
  const firstCopies = new Map<ClientResult, Receipt[]>();
  const missed: LoadReport['missed'] = [];
  const disordered: number[] = [];
  for (const client of connected) {
    const inRange = client.receipts.filter((each) => each.seq >= first && each.seq <= last);
    // In order means each seq is higher than the one before: no repeat, no step back.
    if (inRange.some((each, i) => i > 0 && each.seq <= (inRange[i - 1]?.seq ?? -Infinity))) {
      disordered.push(client.id);
    }
    const copies = new Map<number, Receipt>();
    for (const receipt of inRange) {
      if (!copies.has(receipt.seq)) {
        copies.set(receipt.seq, receipt);
      }
    }
    firstCopies.set(client, [...copies.values()]);
    const missing = seqs.filter((seq) => !copies.has(seq));
    if (missing.length > 0) {
      missed.push({ client: client.id, seqs: missing });
    }
  }
  const receipts = [...firstCopies.values()].flat();
  const timed = receipts.flatMap((receipt) =>
    receipt.sentAt === null ? [] : [{ ...receipt, sentAt: receipt.sentAt }],
  );

  const pings = connected.flatMap((client) => client.pingsMs);
  const fastestBallMs =
    timed.length === 0 ? null : Math.min(...timed.map((r) => r.receivedAt - r.sentAt));
  const clock: ClockEstimate | null =
    fastestBallMs === null || pings.length === 0
      ? null
      : {
          offsetMs: fastestBallMs - Math.min(...pings) / 2,
          minRttMs: Math.min(...pings),
          fastestBallMs,
        };
  // Arrival times here, moved onto the server's clock.
  const network = (r: { receivedAt: number; sentAt: number }, offsetMs: number): number =>
    r.receivedAt - offsetMs - r.sentAt;
  const total = (r: { receivedAt: number; createdAt: number }, offsetMs: number): number =>
    r.receivedAt - offsetMs - r.createdAt;

  const balls: BallStats[] = seqs.map((seq) => {
    const copies = receipts.filter((receipt) => receipt.seq === seq);
    const timedCopies = timed.filter((receipt) => receipt.seq === seq);
    const times = copies.map((receipt) => receipt.receivedAt);
    return {
      seq,
      receivedBy: copies.length,
      serverMs: maxOrNull(timedCopies.map((r) => r.sentAt - r.createdAt)),
      maxNetworkMs:
        clock === null ? null : maxOrNull(timedCopies.map((r) => network(r, clock.offsetMs))),
      maxDelayMs:
        clock === null ? null : maxOrNull(timedCopies.map((r) => total(r, clock.offsetMs))),
      spreadMs: copies.length === 0 ? null : Math.max(...times) - Math.min(...times),
    };
  });

  const connectFailures = clients
    .filter((client) => !client.connected)
    .map((client) => ({ client: client.id, error: client.connectError ?? 'did not connect' }));
  const closedEarly = connected.flatMap((client) =>
    client.closedEarly === undefined ? [] : [{ client: client.id, detail: client.closedEarly }],
  );
  const withoutSentAt = receipts.length - timed.length;
  const createdAt = new Map(receipts.map((receipt) => [receipt.seq, receipt.createdAt]));
  let longestGap: LoadReport['longestGap'] = null;
  for (const seq of seqs.slice(1)) {
    const from = createdAt.get(seq - 1);
    const to = createdAt.get(seq);
    if (
      from !== undefined &&
      to !== undefined &&
      (longestGap === null || to - from > longestGap.ms)
    ) {
      longestGap = { fromSeq: seq - 1, toSeq: seq, ms: to - from };
    }
  }
  const delay = clock === null ? null : stats(timed.map((r) => total(r, clock.offsetMs)));

  return {
    clients: clients.length,
    connected: connected.length,
    balls,
    clock,
    server: stats(balls.flatMap((ball) => (ball.serverMs === null ? [] : [ball.serverMs]))),
    network: clock === null ? null : stats(timed.map((r) => network(r, clock.offsetMs))),
    delay,
    withoutSentAt,
    missed,
    disordered,
    connectFailures,
    closedEarly,
    maxDelayLimitMs,
    longestGap,
    passed:
      connectFailures.length === 0 &&
      closedEarly.length === 0 &&
      missed.length === 0 &&
      disordered.length === 0 &&
      withoutSentAt === 0 &&
      delay !== null &&
      delay.max < maxDelayLimitMs,
  };
}

function list(items: string[]): string {
  return items.length === 0 ? 'none' : items.join('; ');
}

function ms(value: number): string {
  return `${Math.round(value)} ms`;
}

function statsLine(label: string, unit: string, value: Stats): string {
  return `${label} over ${value.count} ${unit}: p50 ${ms(value.p50)}, p95 ${ms(value.p95)}, max ${ms(value.max)}`;
}

export function formatReport(report: LoadReport): string[] {
  const lines = [
    'Per ball: server = createdAt to sentAt, both on the server clock; network = sentAt to',
    'arrival here; total = createdAt to arrival. Network and total have the clock offset removed.',
  ];
  for (const ball of report.balls) {
    const spread = `spread ${ms(ball.spreadMs ?? 0)}`;
    let line = `  seq ${ball.seq}: ${ball.receivedBy}/${report.connected} clients`;
    if (ball.receivedBy > 0 && ball.serverMs === null) {
      line += `, no sentAt, ${spread}`;
    } else if (ball.receivedBy > 0) {
      line += `, server ${ms(ball.serverMs ?? 0)}`;
      if (ball.maxNetworkMs !== null && ball.maxDelayMs !== null) {
        line += `, network max ${ms(ball.maxNetworkMs)}, total max ${ms(ball.maxDelayMs)}`;
      }
      line += `, ${spread}`;
    }
    lines.push(line);
  }

  const first = report.balls[0];
  const last = report.balls.at(-1);
  lines.push(`Clients: ${report.connected} connected of ${report.clients}`);
  lines.push(
    first === undefined || last === undefined
      ? 'Balls: none in the measured window'
      : `Balls: ${report.balls.length} (seq ${first.seq} to ${last.seq})`,
  );
  if (report.longestGap !== null) {
    const { fromSeq, toSeq, ms: gapMs } = report.longestGap;
    lines.push(
      `Longest gap between balls: ${(gapMs / 1000).toFixed(1)} s (seq ${fromSeq} to ${toSeq})`,
    );
  }
  if (report.clock !== null) {
    const { offsetMs, minRttMs, fastestBallMs } = report.clock;
    // "0 ms behind" reads like a fault: an offset that rounds to 0 ms is in step.
    const relation =
      Math.round(Math.abs(offsetMs)) === 0
        ? 'in step with'
        : `${ms(Math.abs(offsetMs))} ${offsetMs < 0 ? 'behind' : 'ahead of'}`;
    lines.push(
      `Clock: this machine is ${relation} the server ` +
        `(fastest ball ${ms(fastestBallMs)} after its sentAt, minus half the fastest ping round trip of ${ms(minRttMs)})`,
    );
  }
  if (report.server !== null) {
    lines.push(statsLine('Server, createdAt to sentAt,', 'balls', report.server));
  }
  if (report.network !== null) {
    lines.push(statsLine('Network, sentAt to arrival,', 'receipts', report.network));
  }
  if (report.delay !== null) {
    lines.push(statsLine('Total, createdAt to arrival,', 'receipts', report.delay));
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
      `PASS: every client got every ball in order; max delay ${ms(report.delay.max)} ` +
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
  if (report.withoutSentAt > 0) {
    reasons.push(
      `${report.withoutSentAt} receipt(s) without sentAt: the server is older than sentAt, so deploy it first`,
    );
  }
  if (report.balls.length === 0) {
    reasons.push('no ball arrived in the measured window (is the simulator running?)');
  } else if (report.clock === null && report.withoutSentAt === 0) {
    reasons.push('no ping was answered, so the clock offset is unknown');
  } else if (report.delay !== null && report.delay.max >= report.maxDelayLimitMs) {
    reasons.push(`max delay ${ms(report.delay.max)} >= ${report.maxDelayLimitMs} ms`);
  }
  lines.push(`FAIL: ${reasons.join('; ')}`);
  return lines;
}

// A ball message's seq, createdAt and sentAt (ms); null for anything else (other message types).
function parseBall(
  data: WebSocket.RawData,
): { seq: number; createdAt: number; sentAt: number | null } | null {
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
  const { type, seq, createdAt, sentAt } = message as Record<string, unknown>;
  if (type !== 'ball' || typeof seq !== 'number' || typeof createdAt !== 'string') {
    return null;
  }
  const created = Date.parse(createdAt);
  const sent = typeof sentAt === 'string' ? Date.parse(sentAt) : Number.NaN;
  return Number.isNaN(created)
    ? null
    : { seq, createdAt: created, sentAt: Number.isNaN(sent) ? null : sent };
}

export async function runLoadTest(
  options: LoadOptions,
  progress: (line: string) => void = () => undefined,
): Promise<LoadReport> {
  const { url, clients: count, durationMs } = options;
  const joinTimeoutMs = options.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;
  const graceMs = options.graceMs ?? 2000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;

  const results: ClientResult[] = [];
  const sockets: WebSocket[] = [];
  // Set when the test closes the sockets itself, so those closes are not reported.
  let finished = false;

  progress(`Connecting ${count} clients to ${url} ...`);
  const connecting = Array.from({ length: count }, (_, index) => {
    const result: ClientResult = { id: index + 1, connected: false, receipts: [], pingsMs: [] };
    results.push(result);
    return new Promise<void>((resolve) => {
      const ws = new WebSocket(url, { handshakeTimeout: connectTimeoutMs });
      sockets.push(ws);
      ws.on('message', (data, isBinary) => {
        const receivedAt = Date.now();
        const ball = isBinary ? null : parseBall(data);
        if (ball !== null) {
          result.receipts.push({ ...ball, receivedAt });
        }
      });
      // Round trips for the clock estimate: one ping at a time, timed on this machine only.
      let pingStarted: number | null = null;
      const ping = (): void => {
        if (pingStarted === null && ws.readyState === WebSocket.OPEN) {
          pingStarted = performance.now();
          ws.ping();
        }
      };
      ws.on('pong', () => {
        if (pingStarted !== null) {
          result.pingsMs.push(performance.now() - pingStarted);
          pingStarted = null;
        }
      });
      const pinging = setInterval(ping, PING_EVERY_MS);
      ws.once('close', () => clearInterval(pinging));
      ws.once('open', () => {
        result.connected = true;
        ping();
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
