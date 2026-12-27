import { afterEach, expect, it, vi } from 'vitest';
import type { Ball, Match } from './match';

const sockets: FakeSocket[] = [];

class FakeSocket {
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: { data: string }) => void;
  close = vi.fn();

  constructor(readonly url: string) {
    sockets.push(this);
  }

  sendFrame(seq: number) {
    this.emit({ type: 'ball', ...ball(seq) });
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

// `page` is the page's own address when the app is served by the API server itself: no API or
// WebSocket URL is configured then, and both come from the page's origin.
async function start({
  viewers = 4,
  page,
  lastSeq = 1,
}: { viewers?: number; page?: string; lastSeq?: number } = {}) {
  vi.useFakeTimers();
  if (page === undefined) {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test');
    vi.stubEnv('NEXT_PUBLIC_WS_URL', 'wss://api.test/ws');
  } else {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '');
    vi.stubEnv('NEXT_PUBLIC_WS_URL', '');
    vi.stubGlobal('location', new URL(page));
  }
  vi.stubGlobal('WebSocket', FakeSocket);
  const requests = vi.fn(async (url: string) => {
    const { pathname } = new URL(url, page);
    if (pathname === '/api/matches') {
      const match: Match = {
        id: 'demo',
        cycle: 1,
        teamA: 'India',
        teamB: 'Australia',
        status: 'live',
        lastSeq,
        viewers,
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

it("uses the page's own origin when no URLs are configured: https gives wss, http gives ws", async () => {
  const secure = await start({ page: 'https://live.test/' });
  expect(String(sockets[0]!.url)).toBe('wss://live.test/ws?matchId=demo&since=1');
  expect(secure.requests.mock.calls.map(([url]) => url)).toEqual([
    '/api/matches',
    '/api/matches/demo/balls?since=0',
  ]);
  secure.stop();

  sockets.length = 0;
  const local = await start({ page: 'http://localhost:4000/' });
  expect(String(sockets[0]!.url)).toBe('ws://localhost:4000/ws?matchId=demo&since=1');
  local.stop();
});

// The server keeps 24 hours of balls (25 Dec), so the page asks only for its latest ones.
it('loads only the latest 200 balls: since is the match lastSeq minus 200', async () => {
  const { requests, stop } = await start({ lastSeq: 5000 });
  expect(requests.mock.calls.map(([url]) => url)).toEqual([
    'https://api.test/api/matches',
    'https://api.test/api/matches/demo/balls?since=4800',
  ]);
  stop();
});

it('reloads the match and its latest balls when the replay reports a gap', async () => {
  const { requests, stop, state } = await start();
  const socket = sockets[0]!;
  // Retention deleted 2 to 9: the replay starts at 10.
  socket.sendFrame(10);
  socket.sendFrame(11);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 10, 11]);
  requests.mockImplementation(async (url: string) => {
    if (new URL(url).pathname === '/api/matches') {
      const match: Match = {
        id: 'demo',
        cycle: 1,
        teamA: 'India',
        teamB: 'Australia',
        status: 'live',
        lastSeq: 12,
      };
      return Response.json([match]);
    }
    return Response.json({ balls: [ball(10), ball(11), ball(12)] });
  });

  socket.emit({ type: 'replay_done', count: 2, gap: true });
  await vi.advanceTimersByTimeAsync(0);

  expect(requests).toHaveBeenCalledTimes(4);
  expect(state().balls.map((b) => b.seq)).toEqual([10, 11, 12]);
  stop();
});

it('does not reload after a replay without a gap', async () => {
  const { requests, stop } = await start();
  sockets[0]!.emit({ type: 'replay_done', count: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(requests).toHaveBeenCalledTimes(2);
  stop();
});

it('uses REST only at startup and uses the server count before the first live ball', async () => {
  const { requests, stop, state } = await start();
  const first = sockets[0]!;
  expect(String(first.url)).toBe('wss://api.test/ws?matchId=demo&since=1');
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
  first.sendFrame(99);
  second.sendFrame(2);
  second.sendFrame(3);
  second.sendFrame(3);
  second.emit({ type: 'leaderboard', leaderboard: [] });
  second.sendFrame(4);
  expect(state().banner).toBe('Reconnecting…');
  second.emit({ type: 'replay_done', count: 2 });
  expect(state().banner).toBe('Back online · Caught up on 2 deliveries');
  second.emit({ type: 'replay_done', count: 9 });
  second.sendFrame(5);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(state().banner).toBe('Back online · Caught up on 2 deliveries');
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

it('shows an admin stop at once, and goes live again only on a new ball after the replay', async () => {
  const { state, stop } = await start();
  sockets[0]!.emit({ type: 'replay_done', count: 0 });
  sockets[0]!.emit({ type: 'match_status', status: 'stopped', resumesAt: null });
  expect(state().match?.status).toBe('stopped');

  // A reconnect replays what was missed: old balls say nothing about a restart.
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  const again = sockets[1]!;
  again.sendFrame(2);
  expect(state().match?.status).toBe('stopped');
  // Caught up, a new ball means the match was restarted (and its live message was missed).
  again.emit({ type: 'replay_done', count: 1 });
  again.sendFrame(3);
  expect(state().match).toMatchObject({ status: 'live', resumesAt: null });
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  stop();
});

it('shows the server viewer count, hides it after a drop, and ignores old sockets and bad values', async () => {
  const { state, stop } = await start();
  const first = sockets[0]!;
  // From GET /api/matches until the first viewers message.
  expect(state().viewers).toBe(4);
  first.emit({ type: 'viewers', matchId: 'demo', count: 52 });
  expect(state().viewers).toBe(52);
  first.emit({ type: 'viewers', matchId: 'other', count: 7 });
  first.emit({ type: 'viewers', matchId: 'demo', count: -1 });
  first.emit({ type: 'viewers', matchId: 'demo', count: 1.5 });
  expect(state().viewers).toBe(52);

  first.onclose!({ code: 1006 });
  expect(state().viewers).toBeNull();
  await vi.advanceTimersByTimeAsync(1000);
  first.emit({ type: 'viewers', matchId: 'demo', count: 9 });
  expect(state().viewers).toBeNull();
  sockets[1]!.emit({ type: 'viewers', matchId: 'demo', count: 51 });
  expect(state().viewers).toBe(51);
  stop();
});
// GET /api/matches counts open sockets, and this page's own isn't open yet. Alone on the page,
// a fan saw "0 watching" until the server's first viewers message: up to 2 s after a reload,
// when the old page's leave had just started a throttle window (viewers.ts). 25 Dec.
it('counts this page from the start: a REST count of 0 shows as 1', async () => {
  const { state, stop } = await start({ viewers: 0 });
  expect(state().viewers).toBe(1);
  sockets[0]!.emit({ type: 'viewers', matchId: 'demo', count: 1 });
  expect(state().viewers).toBe(1);
  stop();
});
it('attaches over results to the closing ball cycle', async () => {
  const { state, stop } = await start();
  const socket = sockets[0]!;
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
  socket.sendFrame(2);
  socket.sendFrame(3);
  socket.emit({ type: 'replay_done', count: 2 });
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
  const line = { type: 'commentary', seq: 2, source: 'ai', text: 'A sharp single.' };
  const before = state();
  socket.emit(line);
  expect(state()).toBe(before);
  socket.sendFrame(2);
  expect(state().balls.at(-1)?.commentary).toBe('Single');
  socket.emit({ ...line, seq: 20 });
  socket.emit({ type: 'replay_done', count: 1 });
  socket.sendFrame(3);
  socket.emit(line);
  expect(state().balls[1]).toMatchObject({ commentary: line.text, commentarySource: 'ai' });
  expect(state().balls.at(-1)?.commentary).toBe('Single');
  expect(state().banner).toBe('Back online · Caught up on 1 delivery');
  socket.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets[2]!.url).toContain('since=3');
  stop();
});

it('resumes an interrupted replay across a retention gap and a new cycle', async () => {
  const { requests, state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.sendFrame(41);
  sockets[1]!.onclose!({ code: 1011 });
  await vi.advanceTimersByTimeAsync(2000);
  const socket = sockets[2]!;
  expect(socket.url).toContain('since=41');
  sockets[1]!.emit({ type: 'replay_done', count: 9 });
  socket.sendFrame(41);
  socket.emit({ type: 'ball', ...ball(42), cycle: 2 });
  expect(state().banner).toBe('Reconnecting…');
  socket.emit({ type: 'replay_done', count: 1 });
  socket.emit({ type: 'ball', ...ball(43), cycle: 2 });
  expect(state().balls.map((b) => b.seq)).toEqual([42, 43]);
  expect(state().banner).toBe('Back online · Caught up on 1 delivery');
  expect(requests).toHaveBeenCalledTimes(2);
  stop();
});

it('reports zero for an immediate live return and cancels an old banner on another drop', async () => {
  const { state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  sockets[1]!.emit({ type: 'replay_done', count: 0 });
  expect(state().banner).toBe('Back online');
  sockets[1]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().banner).toBe('Reconnecting…');
  stop();
});

it('waits for a valid marker through silence and uses its count without estimating', async () => {
  const { state, stop } = await start();
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  const socket = sockets[1]!;
  socket.sendFrame(2);
  for (const count of [-1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    socket.emit({ type: 'replay_done', count });
  }
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state().banner).toBe('Reconnecting…');
  socket.emit({ type: 'replay_done', count: 7 });
  expect(state().banner).toBe('Back online · Caught up on 7 deliveries');
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().banner).toBe('');
  stop();
});

it('shows Reconnecting… only after a second down; a shorter drop shows no banner at all', async () => {
  const { state, banners, stop } = await start();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  sockets[0]!.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(0);
  sockets[1]!.sendFrame(2);
  sockets[1]!.emit({ type: 'replay_done', count: 1 });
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
  sockets[2]!.emit({ type: 'replay_done', count: 0 });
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

// Render's free plan sleeps when idle: the first load can fail while the server starts.
async function startCold(failures: number) {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test');
  vi.stubEnv('NEXT_PUBLIC_WS_URL', 'wss://api.test/ws');
  vi.stubGlobal('WebSocket', FakeSocket);
  let calls = 0;
  const fetches = vi.fn(async (url: string) => {
    calls += 1;
    // One request per failed attempt: the matches list fails, so the balls (which need its
    // lastSeq, since 25 Dec) are never asked for.
    if (calls <= failures) return new Response('', { status: 503 });
    if (new URL(url).pathname === '/api/matches') {
      return Response.json([
        { id: 'demo', cycle: 1, teamA: 'India', teamB: 'Australia', status: 'live', lastSeq: 1 },
      ]);
    }
    return Response.json({ balls: [ball(1)] });
  });
  vi.stubGlobal('fetch', fetches);
  const { subscribe } = await import('./feed');
  const changed = vi.fn<Parameters<typeof subscribe>[0]>();
  const stop = subscribe(changed);
  await vi.advanceTimersByTimeAsync(0);
  return { fetches, stop, state: () => changed.mock.lastCall?.[0] };
}

// Render answers quickly while a sleeping server wakes (about a minute), so even tries that fail
// at once must span that minute: waits of 2, 4, 8, 16 and 30 s.
it('retries a failed first load for about a minute, then shows the error with Retry', async () => {
  const { fetches, stop, state } = await startCold(6);
  expect(fetches).toHaveBeenCalledTimes(1);
  expect(state()?.error ?? null).toBeNull();
  for (const [seconds, calls] of [
    [2, 2],
    [4, 3],
    [8, 4],
    [16, 5],
    [30, 6],
  ] as const) {
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(fetches).toHaveBeenCalledTimes(calls - 1);
    expect(state()?.error ?? null).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetches).toHaveBeenCalledTimes(calls);
  }
  expect(state()?.error).toBe('Couldn’t load the match.');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetches).toHaveBeenCalledTimes(6);
  expect(sockets).toHaveLength(0);
  stop();
});

it('connects once a retried first load succeeds, with no error shown', async () => {
  const { stop, state } = await startCold(1);
  expect(sockets).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2000);
  expect(state()?.match?.id).toBe('demo');
  expect(state()?.error).toBeNull();
  expect(sockets).toHaveLength(1);
  stop();
});

it('closes the socket while the page is hidden, so it leaves the viewer count, and catches up when shown', async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  const changed = () => page.dispatchEvent(new Event('visibilitychange'));
  const { requests, state, banners, stop } = await start();
  const first = sockets[0]!;
  first.emit({ type: 'viewers', matchId: 'demo', count: 3 });
  expect(state().viewers).toBe(3);

  page.visibilityState = 'hidden';
  changed();
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(state().viewers).toBeNull();
  // Closed on purpose: no retry and no banner, however long the page stays hidden.
  first.onclose!({ code: 1005 });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
  expect(banners().every((banner) => banner === '')).toBe(true);

  const before = requests.mock.calls.length;
  page.visibilityState = 'visible';
  changed();
  expect(sockets).toHaveLength(2);
  expect(sockets[1]!.url).toContain('since=1');
  sockets[1]!.sendFrame(2);
  sockets[1]!.emit({ type: 'replay_done', count: 1 });
  await vi.advanceTimersByTimeAsync(0);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2]);
  expect(state().banner).toBe('');
  // What the socket would have sent meanwhile and a replay doesn't bring: status, chat, rankings.
  const paths = requests.mock.calls.slice(before).map(([url]) => {
    const { pathname, search } = new URL(url);
    return pathname + search;
  });
  expect(paths).toEqual(
    expect.arrayContaining([
      '/api/matches',
      '/api/matches/demo/chat?limit=50',
      '/api/matches/demo/leaderboard',
    ]),
  );
  stop();
});

it('opens no socket for a page loaded in the background, and connects once it is shown', async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  vi.stubGlobal('document', page);
  const { stop } = await start();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sockets).toHaveLength(0);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(sockets).toHaveLength(1);
  stop();
});

it('fills in an over the socket never scored, from the replayed balls, once', async () => {
  const { state, stop } = await start();
  const socket = sockets[0]!;
  for (let seq = 2; seq <= 6; seq++) socket.sendFrame(seq);
  socket.emit({ type: 'replay_done', count: 5 });
  expect(state().scores).toEqual([{ cycle: 1, innings: 1, over: 1, runs: 6, bucket: '6-10' }]);
  socket.emit({ type: 'replay_done', count: 0 });
  expect(state().scores).toHaveLength(1);
  stop();
});
