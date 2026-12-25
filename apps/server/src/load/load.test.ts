// The load test's pure parts: argument parsing, the analysis of what each client received,
// and the printed report. Full runs against a local server are in load.integration.test.ts.
import { describe, expect, it } from 'vitest';
import {
  analyse,
  DEFAULT_JOIN_TIMEOUT_MS,
  formatReport,
  parseLoadArgs,
  type ClientResult,
  type Receipt,
} from './load.js';

// This machine's clock runs this far ahead of the server's (like a laptop 2.9 s fast).
const AHEAD = 2_900;
// Balls first received inside this window (this machine's clock, ms) are the ones measured.
const WINDOW = { from: 4_000, to: 12_000 };
const ALL_TIME = { from: -Infinity, to: Infinity };

// A ball bowled at createdAt (server clock, ms), sent serverMs later, networkMs on the way:
// it arrives here at sentAt + networkMs, read on a clock `ahead` ms ahead of the server's.
function got(
  seq: number,
  createdAt: number,
  { serverMs = 20, networkMs = 50, ahead = AHEAD } = {},
): Receipt {
  const sentAt = createdAt + serverMs;
  return { seq, createdAt, sentAt, receivedAt: sentAt + networkMs + ahead };
}

// Every client's fastest ping took 100 ms, so half a round trip is 50 ms: the network time
// of the fastest ball in these tests, which makes the estimated offset exactly `ahead`.
function client(id: number, receipts: Receipt[], extra: Partial<ClientResult> = {}): ClientResult {
  return { id, connected: true, receipts, pingsMs: [140, 100], ...extra };
}

describe('analyse', () => {
  it('passes when every client gets every ball, in order, in under 1 s; splits server and network', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500, { serverMs: 25, networkMs: 60 })]),
        client(2, [
          got(10, 2000, { networkMs: 55 }),
          got(11, 4500, { serverMs: 25, networkMs: 300 }),
        ]),
      ],
      WINDOW,
    );

    expect(report.clock).toEqual({ offsetMs: 2900, minRttMs: 100, fastestBallMs: 2950 });
    expect(report.balls).toEqual([
      { seq: 10, receivedBy: 2, serverMs: 20, maxNetworkMs: 55, maxDelayMs: 75, spreadMs: 5 },
      { seq: 11, receivedBy: 2, serverMs: 25, maxNetworkMs: 300, maxDelayMs: 325, spreadMs: 240 },
    ]);
    expect(report.server).toEqual({ count: 2, p50: 20, p95: 25, max: 25 });
    // Nearest rank over [50, 55, 60, 300] and over the totals [70, 75, 85, 325].
    expect(report.network).toEqual({ count: 4, p50: 55, p95: 300, max: 300 });
    expect(report.delay).toEqual({ count: 4, p50: 75, p95: 325, max: 325 });
    expect(report.withoutSentAt).toBe(0);
    expect(report.missed).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it.each([
    ['ahead of', 2900],
    ['behind', -1500],
    ['in step with', 0],
  ])('removes the clock offset when this machine is %s the server', (_label, ahead) => {
    const report = analyse(
      [client(1, [got(10, 2000, { ahead }), got(11, 4500, { networkMs: 80, ahead })])],
      ALL_TIME,
    );

    expect(report.clock?.offsetMs).toBe(ahead);
    expect(report.network).toEqual({ count: 2, p50: 50, p95: 80, max: 80 });
    expect(report.delay).toEqual({ count: 2, p50: 70, p95: 100, max: 100 });
  });

  it('a break (no ball for 20 s, then the next seq) is not a missed ball; the report names the longest gap', () => {
    // seq 11 ends innings 1; seq 12 comes after INNINGS_BREAK_MS, seq 13 a ball interval later.
    const receipts = [got(11, 2000), got(12, 22_000), got(13, 24_500)];
    const report = analyse([client(1, receipts), client(2, receipts)], ALL_TIME);

    expect(report.missed).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.longestGap).toEqual({ fromSeq: 11, toSeq: 12, ms: 20_000 });
    expect(formatReport(report)).toContain('Longest gap between balls: 20.0 s (seq 11 to 12)');
  });

  it('waits longer for the first ball than a 20 s break (PRE_MATCH_MS, the default until 25 Dec)', () => {
    expect(DEFAULT_JOIN_TIMEOUT_MS).toBeGreaterThan(20_000 + 3_000);
  });

  it('names each client that missed a ball, and finds a ball that reached nobody', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500), got(13, 8500)]),
        client(2, [got(10, 2000), got(13, 8500)]),
      ],
      WINDOW,
    );

    expect(report.missed).toEqual([
      { client: 1, seqs: [12] },
      { client: 2, seqs: [11, 12] },
    ]);
    expect(report.balls.find((ball) => ball.seq === 12)).toEqual({
      seq: 12,
      receivedBy: 0,
      serverMs: null,
      maxNetworkMs: null,
      maxDelayMs: null,
      spreadMs: null,
    });
    expect(report.passed).toBe(false);
  });

  it('ignores balls first seen outside the window: before every client had joined, or after the end', () => {
    const report = analyse(
      [
        client(1, [got(9, 500), got(10, 2000), got(14, 9500)]),
        // Joined later than client 1: not having ball 9 is not a miss.
        client(2, [got(10, 2000), got(14, 9500)]),
      ],
      WINDOW,
    );

    expect(report.balls.map((ball) => ball.seq)).toEqual([10]);
    expect(report.missed).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it('fails when the delay from createdAt to arrival, clock offset removed, reaches 1 s', () => {
    // 950 ms on the server + 50 ms on the way = 1000 ms; the raw clock difference is 3900 ms.
    const slow = analyse([client(1, [got(10, 2000, { serverMs: 950 })])], WINDOW);
    const fast = analyse([client(1, [got(10, 2000, { serverMs: 949 })])], WINDOW);

    expect(slow.delay?.max).toBe(1000);
    expect(slow.passed).toBe(false);
    expect(fast.delay?.max).toBe(999);
    expect(fast.passed).toBe(true);
  });

  it('fails on a client that could not connect or was closed early', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000)]),
        {
          id: 2,
          connected: false,
          connectError: 'Unexpected server response: 502',
          receipts: [],
          pingsMs: [],
        },
        client(3, [got(10, 2000)], { closedEarly: 'code 1006' }),
      ],
      WINDOW,
    );

    expect(report.connectFailures).toEqual([
      { client: 2, error: 'Unexpected server response: 502' },
    ]);
    expect(report.closedEarly).toEqual([{ client: 3, detail: 'code 1006' }]);
    expect(report.missed).toEqual([]);
    expect(report.passed).toBe(false);
  });

  it('fails when a client gets a ball twice or out of order', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500)]),
        client(2, [got(10, 2000), got(11, 4500), got(11, 4600)]),
        client(3, [got(11, 4500), got(10, 4700)]),
      ],
      WINDOW,
    );

    expect(report.disordered).toEqual([2, 3]);
    expect(report.passed).toBe(false);
  });

  it('fails when no ball arrived in the window (is the simulator running?)', () => {
    const report = analyse([client(1, [])], WINDOW);

    expect(report.balls).toEqual([]);
    expect(report.clock).toBeNull();
    expect(report.delay).toBeNull();
    expect(report.passed).toBe(false);
  });

  it('fails on messages without sentAt (a server older than sentAt): no clock, no delays', () => {
    const old = { seq: 10, createdAt: 2000, sentAt: null, receivedAt: 4970 };
    const report = analyse([client(1, [old])], WINDOW);

    expect(report.withoutSentAt).toBe(1);
    expect(report.balls).toEqual([
      {
        seq: 10,
        receivedBy: 1,
        serverMs: null,
        maxNetworkMs: null,
        maxDelayMs: null,
        spreadMs: 0,
      },
    ]);
    expect(report.clock).toBeNull();
    expect(report.delay).toBeNull();
    expect(report.passed).toBe(false);
  });

  it('fails when only some messages carry sentAt: a receipt it cannot time cannot pass', () => {
    // e.g. a deploy during the run: one fan got ball 11 from the old server.
    const old = { seq: 11, createdAt: 4500, sentAt: null, receivedAt: 7470 };
    const report = analyse(
      [client(1, [got(10, 2000), got(11, 4500)]), client(2, [got(10, 2000), old])],
      WINDOW,
    );

    expect(report.missed).toEqual([]);
    expect(report.delay).toEqual({ count: 3, p50: 70, p95: 70, max: 70 });
    expect(report.withoutSentAt).toBe(1);
    expect(report.passed).toBe(false);
  });

  it('fails when no ping was answered: the offset is unknown, but the server time still counts', () => {
    const report = analyse([client(1, [got(10, 2000)], { pingsMs: [] })], WINDOW);

    expect(report.clock).toBeNull();
    expect(report.server).toEqual({ count: 1, p50: 20, p95: 20, max: 20 });
    expect(report.network).toBeNull();
    expect(report.delay).toBeNull();
    expect(report.passed).toBe(false);
  });
});

describe('formatReport', () => {
  it('prints one line per ball, the clock offset, the three delays, and ends with PASS', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500, { serverMs: 25, networkMs: 60 })]),
        client(2, [
          got(10, 2000, { networkMs: 55 }),
          got(11, 4500, { serverMs: 25, networkMs: 300 }),
        ]),
      ],
      WINDOW,
    );

    const lines = formatReport(report);

    expect(lines).toContain(
      '  seq 10: 2/2 clients, server 20 ms, network max 55 ms, total max 75 ms, spread 5 ms',
    );
    expect(lines).toContain(
      '  seq 11: 2/2 clients, server 25 ms, network max 300 ms, total max 325 ms, spread 240 ms',
    );
    expect(lines).toContain(
      'Clock: this machine is 2900 ms ahead of the server (fastest ball 2950 ms after its sentAt, minus half the fastest ping round trip of 100 ms)',
    );
    expect(lines).toContain(
      'Server, createdAt to sentAt, over 2 balls: p50 20 ms, p95 25 ms, max 25 ms',
    );
    expect(lines).toContain(
      'Network, sentAt to arrival, over 4 receipts: p50 55 ms, p95 300 ms, max 300 ms',
    );
    expect(lines).toContain(
      'Total, createdAt to arrival, over 4 receipts: p50 75 ms, p95 325 ms, max 325 ms',
    );
    expect(lines.at(-1)).toBe(
      'PASS: every client got every ball in order; max delay 325 ms (limit 1000 ms)',
    );
  });

  it('says "behind" for a clock behind the server, and rounds to whole ms', () => {
    const report = analyse(
      [client(1, [got(10, 2000, { ahead: -1500 })], { pingsMs: [101] })],
      ALL_TIME,
    );

    expect(formatReport(report)).toContain(
      'Clock: this machine is 1501 ms behind the server (fastest ball -1450 ms after its sentAt, minus half the fastest ping round trip of 101 ms)',
    );
  });

  it('says "in step with" when the offset rounds to 0 ms (e.g. the same machine)', () => {
    const report = analyse(
      [client(1, [got(10, 2000, { ahead: 0, networkMs: 0.3 })], { pingsMs: [0.8] })],
      ALL_TIME,
    );

    expect(formatReport(report)).toContain(
      'Clock: this machine is in step with the server (fastest ball 0 ms after its sentAt, minus half the fastest ping round trip of 1 ms)',
    );
  });

  it('names the clients that missed balls and ends with FAIL and the reasons', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500), got(12, 7000, { serverMs: 1150 })]),
        client(2, [got(10, 2000), got(12, 7000, { serverMs: 1150 })]),
      ],
      WINDOW,
    );

    const lines = formatReport(report);

    expect(lines).toContain(
      '  seq 11: 1/2 clients, server 20 ms, network max 50 ms, total max 70 ms, spread 0 ms',
    );
    expect(lines).toContain('Missed: client 2 (seq 11)');
    expect(lines.at(-1)).toBe('FAIL: 1 client(s) missed balls; max delay 1200 ms >= 1000 ms');
  });

  it('explains a missing sentAt or a missing ping in the FAIL line', () => {
    const old = analyse(
      [client(1, [{ seq: 10, createdAt: 2000, sentAt: null, receivedAt: 4970 }])],
      WINDOW,
    );
    const noPing = analyse([client(1, [got(10, 2000)], { pingsMs: [] })], WINDOW);

    expect(formatReport(old)).toContain('  seq 10: 1/1 clients, no sentAt, spread 0 ms');
    expect(formatReport(old).at(-1)).toBe(
      'FAIL: 1 receipt(s) without sentAt: the server is older than sentAt, so deploy it first',
    );
    expect(formatReport(noPing).at(-1)).toBe(
      'FAIL: no ping was answered, so the clock offset is unknown',
    );
  });
});

describe('parseLoadArgs', () => {
  it('takes a ws(s) URL, with 50 clients for 30 s by default', () => {
    expect(parseLoadArgs(['wss://api.example.com/ws?matchId=demo'])).toEqual({
      url: 'wss://api.example.com/ws?matchId=demo',
      clients: 50,
      durationMs: 30_000,
    });
  });

  it('reads the client count and --duration in seconds', () => {
    expect(
      parseLoadArgs(['ws://localhost:4000/ws?matchId=demo', '200', '--duration', '60']),
    ).toEqual({ url: 'ws://localhost:4000/ws?matchId=demo', clients: 200, durationMs: 60_000 });
  });

  it.each([
    ['no URL', []],
    ['an http URL', ['https://api.example.com/ws?matchId=demo']],
    ['0 clients', ['ws://localhost:4000/ws?matchId=demo', '0']],
    ['a client count that is not an integer', ['ws://localhost:4000/ws?matchId=demo', '2.5']],
    ['more than 1000 clients', ['ws://localhost:4000/ws?matchId=demo', '1001']],
    ['a duration of 0', ['ws://localhost:4000/ws?matchId=demo', '--duration', '0']],
    ['a duration that is not a number', ['ws://localhost:4000/ws?matchId=demo', '--duration', 'x']],
    ['an extra argument', ['ws://localhost:4000/ws?matchId=demo', '5', 'more']],
    ['an unknown flag', ['ws://localhost:4000/ws?matchId=demo', '--fast']],
  ])('rejects %s with a usage message', (_label, argv) => {
    expect(() => parseLoadArgs(argv)).toThrow(/Usage/);
  });
});
