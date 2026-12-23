// The load test's pure parts: argument parsing, the analysis of what each client received,
// and the printed report. Full runs against a local server are in load.integration.test.ts.
import { describe, expect, it } from 'vitest';
import { analyse, formatReport, parseLoadArgs, type ClientResult, type Receipt } from './load.js';

// Balls first received inside this window (local clock, ms) are the ones measured.
const WINDOW = { from: 1_000, to: 9_000 };

function got(seq: number, receivedAt: number, delayMs = 50): Receipt {
  return { seq, receivedAt, delayMs };
}

function client(id: number, receipts: Receipt[], extra: Partial<ClientResult> = {}): ClientResult {
  return { id, connected: true, receipts, ...extra };
}

describe('analyse', () => {
  it('passes when every client gets every ball, in order, in under 1 s', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000, 40), got(11, 4500, 60)]),
        client(2, [got(10, 2005, 45), got(11, 4510, 300)]),
      ],
      WINDOW,
    );

    expect(report.balls).toEqual([
      { seq: 10, receivedBy: 2, maxDelayMs: 45, spreadMs: 5 },
      { seq: 11, receivedBy: 2, maxDelayMs: 300, spreadMs: 10 },
    ]);
    // Nearest rank over [40, 45, 60, 300].
    expect(report.delay).toEqual({ count: 4, p50: 45, p95: 300, max: 300 });
    expect(report.missed).toEqual([]);
    expect(report.passed).toBe(true);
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

  it('fails when the max delay reaches the 1 s limit', () => {
    const slow = analyse([client(1, [got(10, 2000, 1000)])], WINDOW);
    const fast = analyse([client(1, [got(10, 2000, 999)])], WINDOW);

    expect(slow.passed).toBe(false);
    expect(fast.passed).toBe(true);
  });

  it('fails on a client that could not connect or was closed early', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000)]),
        { id: 2, connected: false, connectError: 'Unexpected server response: 502', receipts: [] },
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
    expect(report.delay).toBeNull();
    expect(report.passed).toBe(false);
  });
});

describe('formatReport', () => {
  it('prints one line per ball and ends with PASS and the max delay', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000, 40), got(11, 4500, 60)]),
        client(2, [got(10, 2005, 45), got(11, 4510, 300)]),
      ],
      WINDOW,
    );

    const lines = formatReport(report);

    expect(lines).toContain('  seq 10: 2/2 clients, max delay 45 ms, spread 5 ms');
    expect(lines).toContain('  seq 11: 2/2 clients, max delay 300 ms, spread 10 ms');
    expect(lines).toContain('Delay over 4 receipts: p50 45 ms, p95 300 ms, max 300 ms');
    expect(lines.at(-1)).toBe(
      'PASS: every client got every ball in order; max delay 300 ms (limit 1000 ms)',
    );
  });

  it('names the clients that missed balls and ends with FAIL and the reasons', () => {
    const report = analyse(
      [
        client(1, [got(10, 2000), got(11, 4500), got(12, 7000, 1200)]),
        client(2, [got(10, 2000), got(12, 7000)]),
      ],
      WINDOW,
    );

    const lines = formatReport(report);

    expect(lines).toContain('  seq 11: 1/2 clients, max delay 50 ms, spread 0 ms');
    expect(lines).toContain('Missed: client 2 (seq 11)');
    expect(lines.at(-1)).toBe('FAIL: 1 client(s) missed balls; max delay 1200 ms >= 1000 ms');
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
