import { appendBalls, type Ball, type Match } from './match';

export type FeedState = {
  match: Match | null;
  balls: Ball[];
  banner: string;
  error: string | null;
};

export const initialFeed: FeedState = { match: null, balls: [], banner: '', error: null };
export const reconnecting = 'Reconnecting…';

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const base = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '');
  if (!base) throw new Error('Missing API URL');
  const result = await fetch(`${base}/api/matches${path}`, {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!result.ok) throw new Error('Could not load match');
  return result.json();
}

async function deliveries(since: number, signal: AbortSignal) {
  const { balls } = await get<{ balls: Ball[] }>(`/demo/balls?since=${since}`, signal);
  if (!Array.isArray(balls)) throw new Error('Invalid ball feed');
  return balls;
}

function socketUrl(since: number) {
  const url = new URL(process.env.NEXT_PUBLIC_WS_URL ?? '');
  if (url.pathname === '/') url.pathname = '/ws';
  url.searchParams.set('matchId', 'demo');
  url.searchParams.set('since', String(since));
  return url.toString();
}

// A single subscription lives above the tabs. The cursor advances synchronously,
// so consecutive frames never depend on when React renders the score.
export function subscribe(onChange: (state: FeedState) => void) {
  const lifetime = new AbortController();
  let state = initialFeed;
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout>;
  let bannerTimer: ReturnType<typeof setTimeout>;
  let delay = 1000;

  function update(changes: Partial<FeedState>) {
    state = { ...state, ...changes };
    onChange(state);
  }

  const lastSeq = () => state.balls.at(-1)?.seq ?? 0;

  function connect() {
    const ws = new WebSocket(socketUrl(lastSeq()));
    socket = ws;
    let buffer: Ball[] | null = [];

    // There is no end-of-replay frame. REST gives a finite snapshot to count,
    // and fills the gap even on servers that only broadcast live deliveries.
    async function catchUp() {
      const since = lastSeq();
      try {
        let missed = await deliveries(since, lifetime.signal);
        if (ws !== socket) return;
        // WebSocket open can precede room admission. If the first queued
        // frame skips a ball after our snapshot, read again now we're in.
        const through = missed.at(-1)?.seq ?? since;
        const next = buffer?.find((ball) => ball.seq > through);
        if (next && next.seq > through + 1) {
          missed = await deliveries(since, lifetime.signal);
          if (ws !== socket) return;
        }
        const balls = appendBalls(state.balls, missed.concat(buffer ?? []));
        buffer = null;
        delay = 1000;
        if (state.banner === reconnecting) {
          const count = missed.filter((ball) => ball.seq > since).length;
          const banner = `Back live · ${count} missed ball${count === 1 ? '' : 's'} recovered`;
          update({ balls, banner });
          bannerTimer = setTimeout(() => update({ banner: '' }), 3000);
        } else {
          update({ balls });
        }
      } catch {
        if (ws === socket) ws.close();
      }
    }

    ws.onopen = catchUp;
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      let ball: Ball & { type: string };
      try {
        ball = JSON.parse(event.data);
      } catch {
        return;
      }
      if (ball?.type !== 'ball' || !Number.isSafeInteger(ball.seq) || ball.seq <= lastSeq()) return;
      if (buffer) {
        buffer.push(ball);
      } else if (ball.seq > lastSeq() + 1) {
        // A ball could have landed before the server finished joining the room.
        buffer = [ball];
        void catchUp();
      } else {
        update({ balls: appendBalls(state.balls, [ball]) });
      }
    };
    ws.onclose = ({ code }) => {
      if (ws !== socket) return;
      socket = undefined;
      clearTimeout(bannerTimer);
      // The server rejects the query or match after the WebSocket handshake.
      // Repeating the same request automatically cannot fix either one.
      if (code === 4000 || code === 4004) {
        update({
          banner: '',
          error: code === 4004 ? 'Match not found.' : 'The live feed request was rejected.',
        });
        return;
      }
      update({ banner: reconnecting });
      // Full jitter spreads reconnects across the whole window after an outage.
      retryTimer = setTimeout(connect, Math.floor(Math.random() * (delay + 1)));
      delay = Math.min(delay * 2, 10_000);
    };
  }

  async function start() {
    try {
      const [matches, balls] = await Promise.all([
        get<Match[]>('', lifetime.signal),
        deliveries(0, lifetime.signal),
      ]);
      if (lifetime.signal.aborted) return;
      const match = matches.find((item) => item.id === 'demo');
      if (!match) throw new Error('Match unavailable');
      update({ match, balls: appendBalls([], balls) });
      connect();
    } catch {
      if (!lifetime.signal.aborted) update({ error: 'Couldn’t load the match.' });
    }
  }

  void start();
  return () => {
    lifetime.abort();
    clearTimeout(retryTimer);
    clearTimeout(bannerTimer);
    const closing = socket;
    socket = undefined;
    closing?.close();
  };
}
