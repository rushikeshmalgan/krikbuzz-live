import { afterEach, expect, it, vi } from 'vitest';
import type { Ball, Match } from './match';

const sockets: FakeSocket[] = [];

class FakeSocket {
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  close = vi.fn();

  constructor(readonly url: string) {
    sockets.push(this);
  }

  sendFrame(seq: number, type = 'ball') {
    this.onmessage!({ data: JSON.stringify({ type, ...ball(seq) }) });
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
  const history = [ball(1)];
  const requests = vi.fn(async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/matches') {
      const match: Match = {
        id: 'demo',
        teamA: 'India',
        teamB: 'Australia',
        status: 'live',
        lastSeq: 1,
      };
      return Response.json([match]);
    }
    const since = Number(searchParams.get('since'));
    return Response.json({ balls: history.filter((b) => b.seq > since) });
  });
  vi.stubGlobal('fetch', requests);
  const { subscribe } = await import('./feed');
  const changed = vi.fn<Parameters<typeof subscribe>[0]>();
  const stop = subscribe(changed);
  await vi.advanceTimersByTimeAsync(0);
  return { history, requests, stop, state: () => changed.mock.lastCall![0] };
}

afterEach(() => {
  sockets.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('recovers missing balls once, even when the socket replays the same deliveries', async () => {
  const { history, requests, stop, state } = await start();
  const first = sockets[0]!;
  expect(String(first.url)).toBe('wss://api.test/ws?matchId=demo&since=1');
  first.onopen!();
  await vi.advanceTimersByTimeAsync(0);
  expect(requests.mock.calls.map(([url]) => String(url))).toEqual(
    expect.arrayContaining([
      'https://api.test/api/matches',
      'https://api.test/api/matches/demo/balls?since=0',
      'https://api.test/api/matches/demo/balls?since=1',
    ]),
  );
  first.sendFrame(2);
  first.sendFrame(2);
  first.sendFrame(1);
  first.sendFrame(9, 'chat');
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2]);

  first.onclose!();
  expect(state().banner).toBe('Reconnecting…');
  history.push(ball(2), ball(3), ball(4));
  await vi.advanceTimersByTimeAsync(1000);
  const second = sockets[1]!;
  expect(String(second.url)).toBe('wss://api.test/ws?matchId=demo&since=2');
  second.onopen!();
  second.sendFrame(4);
  await vi.advanceTimersByTimeAsync(0);
  expect(String(requests.mock.lastCall![0])).toBe(
    'https://api.test/api/matches/demo/balls?since=2',
  );
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
  expect(state().banner).toBe('Back live · 2 missed balls recovered');
  await vi.advanceTimersByTimeAsync(2999);
  expect(state().banner).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().banner).toBe('');
  stop();
  expect(second.close).toHaveBeenCalled();
});

it('repairs a gap between the REST snapshot and joining the match room', async () => {
  const { history, state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  // The first catch-up request has taken its snapshot but has not resolved.
  history.push(ball(2), ball(3));
  socket.sendFrame(3);
  await vi.advanceTimersByTimeAsync(0);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  stop();
});

it('fills a live gap before advancing the cursor, including frames during the fetch', async () => {
  const { history, state, stop } = await start();
  const socket = sockets[0]!;
  socket.onopen!();
  await vi.advanceTimersByTimeAsync(0);
  history.push(ball(2), ball(3));
  socket.sendFrame(3);
  socket.sendFrame(4);
  await vi.advanceTimersByTimeAsync(0);
  expect(state().balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
  expect(state().banner).toBe('');
  stop();
});

it('backs off failed connections up to ten seconds and cancels retries on cleanup', async () => {
  const { stop } = await start();
  for (const seconds of [1, 2, 4, 8, 10, 10]) {
    const count = sockets.length;
    sockets.at(-1)!.onclose!();
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(count + 1);
  }
  sockets.at(-1)!.onclose!();
  stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(7);
});
