import { api, type Leader } from './api';
import { mergeMessages, type ChatMessage } from './chat-messages';
import { appendBalls, type Ball, type Match } from './match';
import { buckets, type ScoredOver } from './predictions';

export type FeedState = {
  match: Match | null;
  balls: Ball[];
  chat: ChatMessage[];
  leaderboard: Leader[] | null;
  scores: ScoredOver[];
  connection: number;
  banner: string;
  error: string | null;
};

export const initialFeed: FeedState = {
  match: null,
  balls: [],
  chat: [],
  leaderboard: null,
  scores: [],
  connection: 0,
  banner: '',
  error: null,
};
export const reconnecting = 'Reconnecting…';

type Frame =
  | ({ type: 'ball' } & Ball)
  | ({ type: 'chat' } & ChatMessage)
  | ({ type: 'over_scored' } & Omit<ScoredOver, 'cycle'>)
  | { type: 'leaderboard'; leaderboard: Leader[] };

async function deliveries(since: number, signal: AbortSignal) {
  const { balls } = await api<{ balls: Ball[] }>(`/api/matches/demo/balls?since=${since}`, {
    signal,
  });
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
    let precedingBall: Ball | undefined;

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
          update({ balls, banner, connection: state.connection + 1 });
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
      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame?.type === 'chat' && Number.isSafeInteger(frame.id) && frame.user) {
        update({ chat: mergeMessages(state.chat, [frame]) });
        return;
      }
      if (frame?.type === 'leaderboard' && Array.isArray(frame.leaderboard)) {
        update({ leaderboard: frame.leaderboard });
        return;
      }
      if (frame?.type === 'over_scored') {
        // The event omits cycle. The server always sends the closing ball first,
        // even when it ends a game or is still waiting in the catch-up buffer.
        const last = precedingBall ?? state.balls.at(-1);
        if (
          !last ||
          last.innings !== frame.innings ||
          last.over !== frame.over ||
          !buckets.includes(frame.bucket)
        )
          return;
        const score = { ...frame, cycle: last.cycle };
        update({ scores: [...state.scores, score].slice(-20) });
        return;
      }
      if (frame?.type !== 'ball' || !Number.isSafeInteger(frame.seq)) return;
      const ball = frame;
      precedingBall = ball;
      if (ball.seq <= lastSeq()) return;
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
        api<Match[]>('/api/matches', { signal: lifetime.signal }),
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
