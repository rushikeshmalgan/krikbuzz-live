import { afterEach, expect, it, vi } from 'vitest';
import type { Ball, Match } from './match';

const sockets: FakeSocket[] = [];

class FakeSocket {
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: { data: string }) => void;
  close = vi.fn();

  constructor(readonly url: string) {
    sockets.push(this);
  }

  sendFrame(seq: number, age = 0) {
    // The browser and server need not agree on wall-clock time.
    const sent = Date.now() + 60_000;
    this.emit({
      type: 'ball',
      ...ball(seq),
      createdAt: new Date(sent - age).toISOString(),
      sentAt: new Date(sent).toISOString(),
    });
  }

  emit(frame: object) {
    this.onmessage!({ data: JSON.stringify(frame) });
  }
}

function ball(seq: number): Ball {
  return {
    seq,
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: seq,
    legal: true,
    runs: 1,
    extras: 0,
    extraType: null,
    wicket: false,
    score: { runs: seq, wickets: 0, overs: `0.${seq}`, runRate: 6 },
    batter: 'A',
    bowler: 'B',
    commentary: 'Single',
    commentarySource: 'template',
  };
}

async function start() {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test');
  vi.stubEnv('NEXT_PUBLIC_WS_URL', 'wss://api.test/ws');
  vi.stubGlobal('WebSocket', FakeSocket);
  const requests = vi.fn(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/matches') {
      const match: Match = {
        id: 'demo',
        cycle: 1,
        teamA: 'India',
        teamB: 'Australia',
        status: 'live',
        lastSeq: 1,
      };
      return Response.json([match]);
    }
    return Response.json({ balls: [ball(1)] });
  });
  vi.stubGlobal('fetch', requests);
  const { subscribe } = await import('./feed');
  const changed = vi.fn<Parameters<typeof subscribe>[0]>();
  const stop = subscribe(changed);
  await vi.advanceTimersByTimeAsync(0);
  return {
    requests,
    stop,
    state: () => changed.mock.lastCall![0],
    banners: () => changed.mock.calls.map(([feed]) => feed.banner),
  };
}

afterEach(() => {
  sockets.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses REST only at startup and counts unique replay balls before the first live ball', async () => {
  const { requests, stop, state } = await start();
  const first = sockets[0]!;
  expect(String(first.url)).toBe('wss://api.test/ws?matchId=demo&since=1');
  first.onopen!();
  await vi.advanceTimersByTimeAsync(0);
  expect(requests.mock.calls.map(([url]) => url)).toEqual([
    'https://api.test/api/matches',
    'https://api.test/api/matches/demo/balls?since=0',
  ]);
  first.sendFrame(2);
  first.sendFrame(2);
  first.sendFrame(1);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2]);

  first.onclose!({ code: 1006 });
  expect(state().banner).toBe('');
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().banner).toBe('Reconnecting…');
  const second = sockets[1]!;
  expect(String(second.url)).toBe('wss://api.test/ws?matchId=demo&since=2');
  second.onopen!();
  first.sendFrame(99);
  second.sendFrame(2, 6000);
  second.sendFrame(3, 4000);
  second.sendFrame(3, 4000);
  second.emit({ type: 'leaderboard', leaderboard: [] });
  second.sendFrame(4, 1500);
  expect(state().banner).toBe('Reconnecting…');
  await vi.advanceTimersByTimeAsync(800);
  second.sendFrame(5, 12);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(state().banner).toBe('Back live · 2 missed balls recovered');
  second.sendFrame(6);
  await vi.advanceTimersByTimeAsync(2999);
  expect(state().banner).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().banner).toBe('');
  stop();
  expect(second.close).toHaveBeenCalled();
});

it('handles live chat and rankings without moving the ball cursor', async () => {
  const { state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  const chat = {
    type: 'chat',
    id: 7,
    user: { id: 'fan', name: 'Fan' },
    createdAt: new Date(0).toISOString(),
    text: 'Great shot',
  };
  const row = {
    rank: 1,
    userId: 'fan',
    name: 'Fan',
    points: 3,
    predictions: 1,
    exact: 0,
    close: 1,
  };
  socket.emit(chat);
  socket.emit({ type: 'leaderboard', leaderboard: [row] });
  socket.emit(chat);
  await vi.advanceTimersByTimeAsync(0);
  expect(state().chat).toEqual([chat]);
  expect(state().leaderboard).toEqual([row]);
  expect(state().balls).toEqual([ball(1)]);
  socket.emit({ type: 'leaderboard', leaderboard: [] });
  expect(state().leaderboard).toEqual([]);
  stop();
});

it('applies match_status to the match: a break with resumesAt, then live again', async () => {
  const { state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  const resumesAt = '2026-12-24T14:00:10.000Z';

  socket.emit({ type: 'match_status', status: 'innings_break', resumesAt });
  expect(state().match).toMatchObject({ status: 'innings_break', resumesAt });
  socket.emit({ type: 'match_status', status: 'sideways', resumesAt });
  expect(state().match).toMatchObject({ status: 'innings_break', resumesAt });
  socket.emit({ type: 'match_status', status: 'live', resumesAt: null });
  expect(state().match).toMatchObject({ status: 'live', resumesAt: null });
  expect(state().balls).toEqual([ball(1)]);
  stop();
});

it('attaches over results to the closing ball cycle', async () => {
  const { state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  const score = { type: 'over_scored', innings: 1, over: 1, runs: 8, bucket: '6-10' };
  socket.emit({ type: 'ball', ...ball(2), cycle: 2, ballInOver: 6 });
  socket.emit(score);
  socket.emit({ ...score, over: 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(state().scores).toEqual([{ ...score, cycle: 2 }]);
  expect(state().balls.at(-1)?.cycle).toBe(2);
  stop();
});

it('accepts replay on the initial join without a reconnect banner or a second read', async () => {
  const { requests, state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  socket.sendFrame(2, 5000);
  socket.sendFrame(3, 2500);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  expect(state().banner).toBe('');
  expect(requests).toHaveBeenCalledTimes(2);
  stop();
});

it('ignores commentary before a ball and updates only an already received delivery', async () => {
  const { state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  const socket = sockets[1]!;
  socket.onopen!();
  const line = { type: 'commentary', seq: 2, source: 'ai', text: 'A sharp single.' };
  const before = state();
  socket.emit(line);
  expect(state()).toBe(before);
  socket.sendFrame(2, 2000);
  expect(state().balls.at(-1)?.commentary).toBe('Single');
  socket.emit({ ...line, seq: 20 });
  socket.sendFrame(3);
  socket.emit(line);
  expect(state().balls[1]).toMatchObject({ commentary: line.text, commentarySource: 'ai' });
  expect(state().balls.at(-1)?.commentary).toBe('Single');
  expect(state().banner).toBe('Back live · 1 missed ball recovered');
  socket.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets[2]!.url).toContain('since=3');
  stop();
});

it('resumes an interrupted replay across a retention gap and a new cycle', async () => {
  const { requests, state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.onopen!();
  sockets[1]!.sendFrame(41, 3000);
  sockets[1]!.onclose!({ code: 1011 });
  await vi.advanceTimersByTimeAsync(2000);
  const socket = sockets[2]!;
  expect(socket.url).toContain('since=41');
  socket.onopen!();
  socket.sendFrame(41, 3000);
  socket.emit({
    type: 'ball',
    ...ball(42),
    cycle: 2,
    createdAt: new Date(0),
    sentAt: new Date(1000),
  });
  socket.emit({
    type: 'ball',
    ...ball(43),
    cycle: 2,
    createdAt: new Date(2000),
    sentAt: new Date(2000),
  });
  expect(state().balls.map((b) => b.seq)).toEqual([42, 43]);
  expect(state().banner).toBe('Back live · 2 missed balls recovered');
  expect(requests).toHaveBeenCalledTimes(2);
  stop();
});

it('reports zero for an immediate live return and cancels an old banner on another drop', async () => {
  const { state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.onopen!();
  sockets[1]!.sendFrame(2);
  expect(state().banner).toBe('Back live · 0 missed balls recovered');
  sockets[1]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().banner).toBe('Reconnecting…');
  stop();
});

it('finishes on quiet connections when play is stopped', async () => {
  const { state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.onopen!();
  sockets[1]!.sendFrame(2, 2000);
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().banner).toBe('Back live · 1 missed ball recovered');
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().banner).toBe('');
  stop();
});

it('shows Reconnecting… only after a second down; a shorter drop shows no banner at all', async () => {
  const { state, banners, stop } = await start();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  sockets[0]!.onopen!();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(0);
  sockets[1]!.onopen!();
  sockets[1]!.sendFrame(2);
  await vi.advanceTimersByTimeAsync(5000);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2]);
  expect(banners().every((banner) => banner === '')).toBe(true);

  sockets[1]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(999);
  expect(state().banner).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  expect(state().banner).toBe('Reconnecting…');
  stop();
});

it('reconnects at once when the tab becomes visible again, instead of waiting for the retry', async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  const shown = () => page.dispatchEvent(new Event('visibilitychange'));
  const { stop } = await start();
  vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
  sockets[0]!.onopen!();
  shown();
  expect(sockets).toHaveLength(1);

  sockets[0]!.onclose!({ code: 1006 });
  page.visibilityState = 'hidden';
  shown();
  expect(sockets).toHaveLength(1);
  page.visibilityState = 'visible';
  shown();
  expect(sockets).toHaveLength(2);
  expect(sockets[1]!.url).toContain('since=1');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(2);

  stop();
  shown();
  expect(sockets).toHaveLength(2);
});

it.each([4000, 4004])('waits for manual Retry after close code %i', async (code) => {
  const { stop, state } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  // Admission can fail after the WebSocket handshake.
  socket.onclose!({ code });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state().error).toBeTruthy();
  expect(state().banner).toBe('');
  expect(sockets).toHaveLength(1);
  stop();
});

it('clears the reconnect banner when the server rejects a retry', async () => {
  const { stop, state } = await start();
  sockets[0]!.onclose!({ code: 1011 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.onclose!({ code: 4004 });
  expect(state()).toMatchObject({ error: 'Match not found.', banner: '' });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sockets).toHaveLength(2);
  stop();
});

it('samples the full retry window and resets it after a successful catch-up', async () => {
  const { stop, state } = await start();
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(0);
  expect(sockets).toHaveLength(2);

  random.mockReturnValue(0.25);
  sockets[1]!.onclose!({ code: 1011 });
  await vi.advanceTimersByTimeAsync(499);
  expect(sockets).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(sockets).toHaveLength(3);
  sockets[2]!.onopen!();
  sockets[2]!.sendFrame(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(state().error).toBeNull();
  random.mockReturnValue(0.5);
  sockets[2]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(499);
  expect(sockets).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(sockets).toHaveLength(4);
  stop();
});

it('caps the retry window at ten seconds and cancels retries on cleanup', async () => {
  const { stop } = await start();
  vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON);
  for (const seconds of [1, 2, 4, 8, 10, 10]) {
    const count = sockets.length;
    sockets.at(-1)!.onclose!({ code: 1011 });
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(count + 1);
  }
  sockets.at(-1)!.onclose!({ code: 1006 });
  stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(7);
});
