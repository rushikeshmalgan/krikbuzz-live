import { api, type Leader } from './api';
import { mergeMessages, type ChatMessage } from './chat-messages';
import { appendBalls, matchStatuses, type Ball, type Match } from './match';
import { buckets, type ScoredOver } from './predictions';

export type FeedState = {
  match: Match | null;
  balls: Ball[];
  chat: ChatMessage[];
  leaderboard: Leader[] | null;
  scores: ScoredOver[];
  banner: string;
  error: string | null;
};

export const initialFeed: FeedState = {
  match: null,
  balls: [],
  chat: [],
  leaderboard: null,
  scores: [],
  banner: '',
  error: null,
};
export const reconnecting = 'Reconnecting…';

type Frame =
  | ({ type: 'ball'; createdAt: string; sentAt: string } & Ball)
  | { type: 'commentary'; seq: number; text: string; source: 'ai' }
  | ({ type: 'chat' } & ChatMessage)
  | ({ type: 'over_scored' } & Omit<ScoredOver, 'cycle'>)
  | { type: 'leaderboard'; leaderboard: Leader[] }
  | { type: 'match_status'; status: Match['status']; resumesAt: string | null };

async function initialDeliveries(signal: AbortSignal) {
  const { balls } = await api<{ balls: Ball[] }>('/api/matches/demo/balls?since=0', {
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
  // A second disconnect during replay resumes from the new cursor.
  let recovered = 0;

  function update(changes: Partial<FeedState>) {
    state = { ...state, ...changes };
    onChange(state);
  }

  const lastSeq = () => state.balls.at(-1)?.seq ?? 0;

  function connect() {
    const ws = new WebSocket(socketUrl(lastSeq()));
    socket = ws;
    let openedAt = 0;

    function backLive() {
      if (ws !== socket || state.banner !== reconnecting) return;
      clearTimeout(bannerTimer);
      delay = 1000;
      const count = recovered;
      recovered = 0;
      update({ banner: `Back live · ${count} missed ball${count === 1 ? '' : 's'} recovered` });
      bannerTimer = setTimeout(() => update({ banner: '' }), 3000);
    }

    // A stopped simulator may never send a live ball. Don't leave the UI
    // reconnecting after a full delivery interval of silence.
    function waitForLive() {
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(backLive, 3000);
    }

    ws.onopen = () => {
      if (ws !== socket || state.banner !== reconnecting) return;
      openedAt = Date.now();
      waitForLive();
    };
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame?.type === 'commentary') {
        // Non-ball broadcasts may overtake the replay. Never queue an orphan
        // or move the sequence cursor for a replacement line.
        if (frame.source !== 'ai' || typeof frame.text !== 'string') return;
        const index = state.balls.findIndex((ball) => ball.seq === frame.seq);
        const ball = state.balls[index];
        if (!ball) return;
        const balls = state.balls.slice();
        balls[index] = { ...ball, commentary: frame.text, commentarySource: frame.source };
        update({ balls });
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
      if (frame?.type === 'match_status') {
        // A break starts (after its ball) or ends (just before the next ball).
        if (!state.match || !matchStatuses.includes(frame.status)) return;
        const resumesAt = typeof frame.resumesAt === 'string' ? frame.resumesAt : null;
        update({ match: { ...state.match, status: frame.status, resumesAt } });
        return;
      }
      if (frame?.type === 'over_scored') {
        // The event omits cycle. Use the matching closing delivery.
        const last = state.balls.at(-1);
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
      if (frame.seq <= lastSeq()) return;
      update({ balls: appendBalls(state.balls, [frame]) });
      if (state.banner !== reconnecting) return;

      // Replay and live frames have the same shape. Estimate whether the ball
      // predates this connection by comparing durations, avoiding clock skew.
      // This estimate affects only the banner, never delivery acceptance.
      const age = Date.parse(frame.sentAt) - Date.parse(frame.createdAt);
      if (age > Date.now() - openedAt) {
        recovered++;
        waitForLive();
      } else {
        backLive();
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
        initialDeliveries(lifetime.signal),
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
