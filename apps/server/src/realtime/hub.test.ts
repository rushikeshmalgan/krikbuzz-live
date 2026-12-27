// The hub's rooms, broadcast, backpressure and heartbeat, with fake sockets: no network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ball } from '../matches/views.js';
import { ballFrame, createFanConnection, createHub, HEARTBEAT_MS, type FanSocket } from './hub.js';

// ws readyState values.
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

// Records what the hub does to a socket.
class FakeSocket implements FanSocket {
  readyState = OPEN;
  bufferedAmount = 0;
  sent: string[] = [];
  // Viewer counts go to every fan on each join and leave; kept apart so the other tests can
  // compare exact frames.
  viewers: number[] = [];
  pings = 0;
  terminated = false;

  send(data: string): void {
    // Some tests send plain strings, so only a viewers frame is parsed.
    if (data.startsWith('{"type":"viewers"')) {
      this.viewers.push((JSON.parse(data) as { count: number }).count);
      return;
    }
    this.sent.push(data);
  }

  ping(): void {
    this.pings += 1;
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = CLOSED;
  }
}

function fan(matchId = 'demo') {
  const socket = new FakeSocket();
  return { socket, connection: createFanConnection(socket, matchId, null) };
}

function ball(seq: number, matchId = 'demo'): Ball {
  return {
    seq,
    matchId,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legal: true,
    runs: 4,
    extras: 0,
    extraType: null,
    wicket: false,
    batter: 'K. Dhanraj',
    bowler: 'C. Prescott',
    score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 },
    commentary: 'C. Prescott to K. Dhanraj, FOUR!',
    commentarySource: 'template',
    createdAt: '2026-12-23T10:00:00.000Z',
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createFanConnection', () => {
  it('starts alive, with nothing sent yet, and keeps since for the replay', () => {
    const socket = new FakeSocket();

    expect(createFanConnection(socket, 'demo', 42)).toEqual({
      socket,
      matchId: 'demo',
      since: 42,
      alive: true,
      lastSentSeq: 0,
      replaying: false,
      buffer: [],
    });
  });
});

describe('fan count', () => {
  it('is 0 for a match nobody watches', () => {
    expect(createHub().fanCount('demo')).toBe(0);
  });

  it('counts the fans of each match separately', () => {
    const hub = createHub();
    hub.join(fan('demo').connection);
    hub.join(fan('demo').connection);
    hub.join(fan('other').connection);

    expect(hub.fanCount('demo')).toBe(2);
    expect(hub.fanCount('other')).toBe(1);
  });

  it('goes down when a fan leaves; leaving twice is harmless (a drop is followed by a close event)', () => {
    const hub = createHub();
    const a = fan();
    const b = fan();
    hub.join(a.connection);
    hub.join(b.connection);

    hub.leave(a.connection);
    hub.leave(a.connection);
    expect(hub.fanCount('demo')).toBe(1);

    hub.leave(b.connection);
    expect(hub.fanCount('demo')).toBe(0);
  });
});

describe('broadcastBall', () => {
  it('sends {"type":"ball", ...ball, "sentAt"} to every fan of the ball’s match and to no other match', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T10:00:00.250Z'));
    const hub = createHub();
    const a = fan('demo');
    const b = fan('demo');
    const other = fan('other');
    for (const each of [a, b, other]) {
      hub.join(each.connection);
    }

    hub.broadcastBall(ball(7));

    const expected = JSON.stringify({
      type: 'ball',
      ...ball(7),
      sentAt: '2026-12-23T10:00:00.250Z',
    });
    expect(a.socket.sent).toEqual([expected]);
    expect(b.socket.sent).toEqual([expected]);
    expect(other.socket.sent).toEqual([]);
  });

  it('stamps sentAt with the server clock at each broadcast; createdAt stays when the ball was bowled', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const hub = createHub();
    const a = fan('demo');
    hub.join(a.connection);

    vi.setSystemTime(new Date('2026-12-23T10:00:00.040Z'));
    hub.broadcastBall(ball(7));
    vi.setSystemTime(new Date('2026-12-23T10:00:02.540Z'));
    hub.broadcastBall(ball(8));

    const frames = a.socket.sent.map((text) => JSON.parse(text) as Record<string, unknown>);
    expect(frames.map((frame) => [frame.createdAt, frame.sentAt])).toEqual([
      ['2026-12-23T10:00:00.000Z', '2026-12-23T10:00:00.040Z'],
      ['2026-12-23T10:00:00.000Z', '2026-12-23T10:00:02.540Z'],
    ]);
  });

  it('puts "type" first and "seq" second, as in the contract, and sentAt last', () => {
    const frame = ballFrame(ball(7));

    expect(frame).toMatch(/^\{"type":"ball","seq":7,"matchId":"demo",/);
    expect(frame).toMatch(
      /,"createdAt":"[^"]+","sentAt":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"\}$/,
    );
  });

  it('serialises each ball once, however many fans watch', () => {
    const hub = createHub();
    const fans = [fan(), fan(), fan()];
    for (const each of fans) {
      hub.join(each.connection);
    }
    const stringify = vi.spyOn(JSON, 'stringify');

    hub.broadcastBall(ball(7));

    const calls = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(calls).toBe(1);
    for (const each of fans) {
      expect(each.socket.sent).toHaveLength(1);
    }
  });

  it('serialises nothing when nobody watches the match', () => {
    const hub = createHub();
    hub.join(fan('other').connection);
    const stringify = vi.spyOn(JSON, 'stringify');

    hub.broadcastBall(ball(7));

    const calls = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(calls).toBe(0);
  });

  it('records the last seq sent to each fan (the replay deduplicates with it)', () => {
    const hub = createHub();
    const a = fan();
    hub.join(a.connection);

    hub.broadcastBall(ball(7));
    hub.broadcastBall(ball(8));

    expect(a.connection.lastSentSeq).toBe(8);
  });

  it('skips a closing socket without dropping it: its close event removes it', () => {
    const hub = createHub();
    const closing = fan();
    closing.socket.readyState = CLOSING;
    hub.join(closing.connection);

    hub.broadcastBall(ball(7));

    expect(closing.socket.sent).toEqual([]);
    expect(closing.socket.terminated).toBe(false);
    expect(closing.connection.lastSentSeq).toBe(0);
    expect(hub.fanCount('demo')).toBe(1);
  });
});

describe('backpressure', () => {
  it('drops a fan with more than maxBufferedBytes waiting; the others still get the ball', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub({ maxBufferedBytes: 1000 });
    const slow = fan();
    const fast = fan();
    slow.socket.bufferedAmount = 1001;
    hub.join(slow.connection);
    hub.join(fast.connection);

    hub.broadcastBall(ball(7));

    expect(slow.socket.terminated).toBe(true);
    expect(slow.socket.sent).toEqual([]);
    expect(slow.connection.lastSentSeq).toBe(0);
    expect(fast.socket.sent).toHaveLength(1);
    expect(hub.fanCount('demo')).toBe(1);
    expect(warn).toHaveBeenCalledWith('WebSocket fan dropped (1001 bytes waiting): match demo');
  });

  it('keeps a fan at exactly the limit', () => {
    const hub = createHub({ maxBufferedBytes: 1000 });
    const atLimit = fan();
    atLimit.socket.bufferedAmount = 1000;
    hub.join(atLimit.connection);

    hub.broadcastBall(ball(7));

    expect(atLimit.socket.sent).toHaveLength(1);
    expect(atLimit.socket.terminated).toBe(false);
  });

  it('allows 256 KiB waiting by default', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub();
    const atLimit = fan();
    const over = fan();
    atLimit.socket.bufferedAmount = 256 * 1024;
    over.socket.bufferedAmount = 256 * 1024 + 1;
    hub.join(atLimit.connection);
    hub.join(over.connection);

    hub.broadcastBall(ball(7));

    expect(atLimit.socket.sent).toHaveLength(1);
    expect(over.socket.terminated).toBe(true);
  });

  it('drops only the fan whose send throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub();
    const broken = fan();
    const fine = fan();
    broken.socket.send = () => {
      throw new Error('write after end');
    };
    hub.join(broken.connection);
    hub.join(fine.connection);

    hub.broadcastBall(ball(7));

    expect(broken.socket.terminated).toBe(true);
    expect(fine.socket.sent).toHaveLength(1);
    expect(hub.fanCount('demo')).toBe(1);
    expect(warn).toHaveBeenCalledWith('WebSocket fan dropped (send failed: Error): match demo');
  });
});

describe('send', () => {
  it('returns true when the frame went out, false when the fan was dropped or is closing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub({ maxBufferedBytes: 10 });
    const ok = fan();
    const slow = fan();
    const closing = fan();
    slow.socket.bufferedAmount = 11;
    closing.socket.readyState = CLOSING;
    for (const each of [ok, slow, closing]) {
      hub.join(each.connection);
    }

    expect(hub.send(ok.connection, 3, 'frame')).toBe(true);
    expect(hub.send(slow.connection, 3, 'frame')).toBe(false);
    expect(hub.send(closing.connection, 3, 'frame')).toBe(false);
    expect(ok.socket.sent).toEqual(['frame']);
    expect(ok.connection.lastSentSeq).toBe(3);
  });
});

describe('broadcast (messages other than balls: over_scored, leaderboard)', () => {
  const overScored = { type: 'over_scored', innings: 1, over: 2, runs: 7, bucket: '6-10' };

  it('sends the message as JSON to every fan of the match and to no other match', () => {
    const hub = createHub();
    const a = fan('demo');
    const b = fan('demo');
    const other = fan('other');
    for (const each of [a, b, other]) {
      hub.join(each.connection);
    }

    hub.broadcast('demo', overScored);

    const expected = '{"type":"over_scored","innings":1,"over":2,"runs":7,"bucket":"6-10"}';
    expect(a.socket.sent).toEqual([expected]);
    expect(b.socket.sent).toEqual([expected]);
    expect(other.socket.sent).toEqual([]);
  });

  it('serialises the message once however many fans watch, and not at all when nobody does', () => {
    const hub = createHub();
    hub.join(fan('demo').connection);
    hub.join(fan('demo').connection);
    const stringify = vi.spyOn(JSON, 'stringify');

    hub.broadcast('demo', overScored);
    hub.broadcast('nobody', overScored);

    const calls = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(calls).toBe(1);
  });

  it('leaves lastSentSeq alone: only balls have a seq, and the replay deduplicates balls by it', () => {
    const hub = createHub();
    const a = fan();
    hub.join(a.connection);

    hub.broadcastBall(ball(7));
    hub.broadcast('demo', { type: 'leaderboard', leaderboard: [] });

    expect(a.socket.sent).toHaveLength(2);
    expect(a.connection.lastSentSeq).toBe(7);
  });

  it('drops a fan over the backpressure limit, as for balls; the others still get it', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub({ maxBufferedBytes: 1000 });
    const slow = fan();
    const fast = fan();
    slow.socket.bufferedAmount = 1001;
    hub.join(slow.connection);
    hub.join(fast.connection);

    hub.broadcast('demo', overScored);

    expect(slow.socket.terminated).toBe(true);
    expect(fast.socket.sent).toHaveLength(1);
    expect(hub.fanCount('demo')).toBe(1);
  });
});

describe('heartbeat', () => {
  it('pings every fan and marks it as waiting for a pong', () => {
    const hub = createHub();
    const a = fan('demo');
    const b = fan('other');
    hub.join(a.connection);
    hub.join(b.connection);

    hub.heartbeat();

    expect([a.socket.pings, b.socket.pings]).toEqual([1, 1]);
    expect([a.connection.alive, b.connection.alive]).toEqual([false, false]);
  });

  it('drops a fan that did not answer the previous ping', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub();
    const silent = fan();
    hub.join(silent.connection);

    hub.heartbeat();
    hub.heartbeat();

    expect(silent.socket.terminated).toBe(true);
    expect(silent.socket.pings).toBe(1);
    expect(hub.fanCount('demo')).toBe(0);
    expect(warn).toHaveBeenCalledWith('WebSocket fan dropped (no pong): match demo');
  });

  it('keeps a fan that answered (the pong handler sets alive back to true)', () => {
    const hub = createHub();
    const answering = fan();
    hub.join(answering.connection);

    hub.heartbeat();
    answering.connection.alive = true;
    hub.heartbeat();

    expect(answering.socket.terminated).toBe(false);
    expect(answering.socket.pings).toBe(2);
    expect(hub.fanCount('demo')).toBe(1);
  });

  it('drops only the fan whose ping throws: a throw inside a timer would crash the process', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const hub = createHub();
    const broken = fan();
    const fine = fan();
    broken.socket.ping = () => {
      throw new Error('not open');
    };
    hub.join(broken.connection);
    hub.join(fine.connection);

    hub.heartbeat();

    expect(broken.socket.terminated).toBe(true);
    expect(fine.socket.pings).toBe(1);
    expect(hub.fanCount('demo')).toBe(1);
  });

  it('runs every 5 s by default once started, and stops with stop()', () => {
    expect(HEARTBEAT_MS).toBe(5000);
    vi.useFakeTimers();
    const hub = createHub();
    const a = fan();
    hub.join(a.connection);

    hub.start();
    vi.advanceTimersByTime(4_999);
    expect(a.socket.pings).toBe(0);
    vi.advanceTimersByTime(1);
    expect(a.socket.pings).toBe(1);

    hub.stop();
    vi.advanceTimersByTime(60_000);
    expect(a.socket.pings).toBe(1);
  });

  it('start() twice still runs one round per interval', () => {
    vi.useFakeTimers();
    const hub = createHub({ heartbeatMs: 1000 });
    const a = fan();
    hub.join(a.connection);

    hub.start();
    hub.start();
    vi.advanceTimersByTime(1000);

    expect(a.socket.pings).toBe(1);
    hub.stop();
  });
});

describe('viewers (the live count, throttled in viewers.ts)', () => {
  it('sends the count to the match on a join and a leave, once per change, never below 0', () => {
    vi.useFakeTimers();
    const hub = createHub({ viewersIntervalMs: 2000 });
    const first = fan();
    const second = fan();
    const elsewhere = fan('other');
    hub.join(first.connection);
    expect(first.socket.viewers).toEqual([1]);
    hub.join(second.connection);
    hub.join(elsewhere.connection);
    vi.advanceTimersByTime(2000);
    expect(first.socket.viewers).toEqual([1, 2]);
    expect(elsewhere.socket.viewers).toEqual([1]);

    hub.leave(second.connection);
    hub.leave(second.connection);
    hub.leave(first.connection);
    vi.advanceTimersByTime(4000);
    expect(hub.fanCount('demo')).toBe(0);
    // The leaving fans get nothing more; a fan that stayed would have seen 1, then 0.
    expect(second.socket.viewers).toEqual([2]);
    expect(elsewhere.socket.viewers).toEqual([1]);
    hub.stop();
  });

  it('updates the count when the heartbeat drops a fan that stopped answering', () => {
    vi.useFakeTimers();
    const hub = createHub({ viewersIntervalMs: 2000 });
    const stays = fan();
    const silent = fan();
    hub.join(stays.connection);
    hub.join(silent.connection);
    vi.advanceTimersByTime(2000);
    expect(stays.socket.viewers).toEqual([1, 2]);

    stays.connection.alive = true;
    silent.connection.alive = false;
    hub.heartbeat();
    expect(silent.socket.terminated).toBe(true);
    vi.advanceTimersByTime(4000);
    expect(stays.socket.viewers).toEqual([1, 2, 1]);
    // The close event that follows a drop calls leave again, here after the window has ended:
    // nothing changed, so nothing is sent.
    hub.leave(silent.connection);
    vi.advanceTimersByTime(4000);
    expect(stays.socket.viewers).toEqual([1, 2, 1]);
    hub.stop();
  });
});
