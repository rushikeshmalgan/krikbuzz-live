import { api, type Leader } from './api';
import { mergeMessages, type ChatMessage } from './chat-messages';
import { appendBalls, matchStatuses, type Ball, type Match } from './match';
import { buckets, scoredOvers, type ScoredOver } from './predictions';

export type FeedState = {
  match: Match | null;
  balls: Ball[];
  chat: ChatMessage[];
  leaderboard: Leader[] | null;
  scores: ScoredOver[];
  // Open sockets watching (the server's count); null while this page is disconnected.
  viewers: number | null;
  banner: string;
  error: string | null;
};

export const initialFeed: FeedState = {
  match: null,
  balls: [],
  chat: [],
  leaderboard: null,
  scores: [],
  viewers: null,
  banner: '',
  error: null,
};
export const reconnecting = 'Reconnecting…';
// A drop shorter than this (a network blip, a server deploy's switch) never shows a banner.
export const BANNER_DELAY_MS = 1000;

// Waits before each retry of the first load: 60 s in all, as long as a free Render server can
// take to wake (render.com/docs/free). Render can answer at once while it wakes, so the waits
// alone must cover that minute; a try that hangs instead ends at api()'s 15 s timeout.
export const FIRST_LOAD_RETRIES_MS = [2000, 4000, 8000, 16_000, 30_000];

// After a reconnect: replay_done's count is the deliveries this fan missed and has now received.
export function recoveredBanner(count: number) {
  if (count === 0) return 'Back online';
  return `Back online · Caught up on ${count} deliver${count === 1 ? 'y' : 'ies'}`;
}

// The balls the page loads: the latest RECENT_BALLS up to the match's lastSeq, more than a whole
// cycle (a 5-over match bowls about 70 to 90 deliveries). Not since=0: since 25 Dec the server
// keeps 24 hours of balls, about 34,560 or 12 MB.
export const RECENT_BALLS = 200;

type Frame =
  | ({ type: 'ball' } & Ball)
  // gap (25 Dec): retention deleted balls this page missed, so its list has a hole.
  | { type: 'replay_done'; count: number; gap?: boolean }
  | { type: 'commentary'; seq: number; text: string; source: 'ai' }
  | ({ type: 'chat' } & ChatMessage)
  | ({ type: 'over_scored' } & Omit<ScoredOver, 'cycle'>)
  | { type: 'leaderboard'; leaderboard: Leader[] }
  | { type: 'match_status'; status: Match['status']; resumesAt: string | null }
  | { type: 'viewers'; matchId: string; count: number };

// The match, then its latest balls: the second request needs the first one's lastSeq.
async function snapshot(signal: AbortSignal) {
  const matches = await api<Match[]>('/api/matches', { signal });
  const match = Array.isArray(matches) ? matches.find((item) => item.id === 'demo') : undefined;
  if (!match) throw new Error('Match unavailable');
  const since = Number.isSafeInteger(match.lastSeq) ? Math.max(0, match.lastSeq - RECENT_BALLS) : 0;
  const { balls } = await api<{ balls: Ball[] }>(`/api/matches/demo/balls?since=${since}`, {
    signal,
  });
  if (!Array.isArray(balls)) throw new Error('Invalid ball feed');
  return { match, balls };
}

function socketUrl(since: number) {
  // Without NEXT_PUBLIC_WS_URL the page was served by the API server itself: the socket is on
  // the page's own origin, ws: for an http: page and wss: for an https: one.
  const configured = process.env.NEXT_PUBLIC_WS_URL;
  const url = configured ? new URL(configured) : new URL('/ws', location.href);
  if (!configured) url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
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
  let downTimer: ReturnType<typeof setTimeout>;
  let delay = 1000;
  // From a drop until the replay_done of the connection that recovers. The reconnecting banner
  // shows only once this has lasted BANNER_DELAY_MS, so recovery reads this flag, not the banner.
  let recovering = false;
  // Until this connection's replay_done: its balls are replayed, so they may be older than the
  // match's latest status.
  let replaying = true;
  // Socket messages that set the rankings or the match status: a refresh() answer that left
  // the server before one of them must not overwrite it.
  let boardFrames = 0;
  let statusFrames = 0;

  function update(changes: Partial<FeedState>) {
    state = { ...state, ...changes };
    onChange(state);
  }

  const lastSeq = () => state.balls.at(-1)?.seq ?? 0;

  function connect() {
    // A hidden page opens no socket (27 Dec): onVisible connects once it is shown.
    if (page?.visibilityState === 'hidden') return;
    const ws = new WebSocket(socketUrl(lastSeq()));
    socket = ws;
    replaying = true;
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      let frame: Frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame?.type === 'replay_done') {
        // Every join replays from the cursor, the first one too: only a reconnect is news.
        // The server sends it after the last replayed ball and before any live one, and a
        // failed replay closes the socket instead, so this always means "caught up".
        const { count } = frame;
        replaying = false;
        fillScores();
        // The replay could not start right after this page's last ball: reload the match and
        // its latest balls. Live balls keep coming over this socket meanwhile.
        if (frame.gap === true) void reloadSnapshot();
        if (!recovering || !Number.isSafeInteger(count) || count < 0) return;
        recovering = false;
        clearTimeout(downTimer);
        clearTimeout(bannerTimer);
        delay = 1000;
        // Back before the banner showed: nothing to announce.
        if (state.banner !== reconnecting) return;
        update({ banner: recoveredBanner(count) });
        bannerTimer = setTimeout(() => update({ banner: '' }), 3000);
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
        boardFrames += 1;
        update({ leaderboard: frame.leaderboard });
        return;
      }
      if (frame?.type === 'viewers') {
        if (frame.matchId !== 'demo' || !Number.isSafeInteger(frame.count) || frame.count < 0)
          return;
        update({ viewers: frame.count });
        return;
      }
      if (frame?.type === 'match_status') {
        // A break starts (after its ball) or ends (just before the next ball).
        if (!state.match || !matchStatuses.includes(frame.status)) return;
        statusFrames += 1;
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
      const balls = appendBalls(state.balls, [frame]);
      // A live ball while stopped: the admin restarted the match, and its match_status went out
      // before this page joined. (A replayed ball may be older than the stop, so it doesn't count.)
      if (!replaying && state.match?.status === 'stopped') {
        update({ balls, match: { ...state.match, status: 'live', resumesAt: null } });
        return;
      }
      update({ balls });
    };
    ws.onclose = ({ code }) => {
      if (ws !== socket) return;
      socket = undefined;
      clearTimeout(bannerTimer);
      // This page is no longer one of the viewers; the next connection gets a fresh count.
      if (state.viewers !== null) update({ viewers: null });
      // The server rejects the query or match after the WebSocket handshake.
      // Repeating the same request automatically cannot fix either one.
      if (code === 4000 || code === 4004) {
        recovering = false;
        clearTimeout(downTimer);
        update({
          banner: '',
          error: code === 4004 ? 'Match not found.' : 'The live feed request was rejected.',
        });
        return;
      }
      if (!recovering) {
        // A second drop during recovery keeps the first one's banner timing.
        recovering = true;
        if (state.banner) update({ banner: '' });
        downTimer = setTimeout(() => update({ banner: reconnecting }), BANNER_DELAY_MS);
      }
      // Full jitter spreads reconnects across the whole window after an outage.
      retryTimer = setTimeout(connect, Math.floor(Math.random() * (delay + 1)));
      delay = Math.min(delay * 2, 10_000);
    };
  }

  // Back on the tab: the socket was closed while the page was hidden (onHidden), or a phone
  // dropped it, and the next retry can be up to 10 s away. Reconnect now: the replay brings the
  // missed balls, refresh() the rest. Not after a rejected request (error).
  function onVisible() {
    if (document.visibilityState !== 'visible' || socket || !state.match || state.error) return;
    clearTimeout(retryTimer);
    delay = 1000;
    connect();
    void refresh();
  }

  // Hidden (27 Dec): a tab in the background, a locked phone, a laptop whose lid is shut. Close
  // the socket, so the server takes this page out of the viewer count at once (a closed socket
  // leaves at once; measured live, 0.4 s), and wait for onVisible. The server's heartbeat can't
  // do this on Render: its proxy answers the server's pings itself, so a sleeping laptop stayed
  // counted (measured live on 27 Dec: a socket that never answered got no ping in 75 s, and
  // stayed). A retry due meanwhile waits too. No banner: nothing is wrong.
  function onHidden() {
    if (!state.match || state.error) return;
    clearTimeout(retryTimer);
    const closing = socket;
    socket = undefined;
    closing?.close();
    if (state.viewers !== null) update({ viewers: null });
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') onHidden();
    else onVisible();
  }

  // What the socket sends only once, and a replay doesn't bring back (it replays balls): the
  // match's status, the latest chat and the rankings. Each answer is applied on its own, and a
  // failed one leaves the page as it was.
  async function refresh() {
    const { signal } = lifetime;
    const boardAt = boardFrames;
    const statusAt = statusFrames;
    const get = <T>(path: string, apply: (data: T | undefined) => void) =>
      api<T>(path, { signal }).then(
        (data) => {
          if (!signal.aborted) apply(data);
        },
        () => {
          // The page keeps what it has.
        },
      );
    await Promise.all([
      get<Match[]>('/api/matches', (matches) => {
        const match = Array.isArray(matches)
          ? matches.find((item) => item.id === 'demo')
          : undefined;
        if (!match || !state.match || statusFrames !== statusAt) return;
        if (!matchStatuses.includes(match.status)) return;
        update({
          match: { ...state.match, status: match.status, resumesAt: match.resumesAt ?? null },
        });
      }),
      get<{ messages: ChatMessage[] }>('/api/matches/demo/chat?limit=50', (data) => {
        if (Array.isArray(data?.messages))
          update({ chat: mergeMessages(state.chat, data.messages) });
      }),
      get<{ leaderboard: Leader[] }>('/api/matches/demo/leaderboard', (data) => {
        if (Array.isArray(data?.leaderboard) && boardFrames === boardAt) {
          update({ leaderboard: data.leaderboard });
        }
      }),
    ]);
  }

  // Over results the socket didn't bring (27 Dec): an over that ended while the page was away,
  // hidden or offline, or before it opened. Worked out from the balls, as the server scores them.
  function fillScores() {
    const key = ({ cycle, innings, over }: ScoredOver) => `${cycle}-${innings}-${over}`;
    const known = new Set(state.scores.map(key));
    const missing = scoredOvers(state.balls).filter((score) => !known.has(key(score)));
    if (missing.length) update({ scores: [...state.scores, ...missing].slice(-20) });
  }

  async function reloadSnapshot() {
    try {
      const { match, balls } = await snapshot(lifetime.signal);
      if (lifetime.signal.aborted) return;
      // Live balls that arrived meanwhile are the snapshot's own or newer: appendBalls keeps
      // only the newer ones.
      update({ match, balls: appendBalls(appendBalls([], balls), state.balls) });
    } catch {
      // The page keeps what it has; the next reconnect replays from its last ball again.
    }
  }

  async function start(attempt = 0) {
    try {
      const { match, balls } = await snapshot(lifetime.signal);
      if (lifetime.signal.aborted) return;
      update({
        match,
        balls: appendBalls([], balls),
        // The server counts open sockets, and this page's opens next (connect() below). So a
        // fan alone on the page would read "0 watching" until the first viewers message, up to
        // 2 s away after a reload (the server throttles it). This page makes it at least 1.
        viewers: Number.isSafeInteger(match.viewers) ? Math.max(match.viewers ?? 0, 1) : null,
      });
      connect();
    } catch {
      if (lifetime.signal.aborted) return;
      // A sleeping server (Render's free plan) can fail or time out while it starts: try again a
      // few times, with the loading skeleton still up, before asking for a manual Retry.
      const wait = FIRST_LOAD_RETRIES_MS[attempt];
      if (wait === undefined) {
        update({ error: 'Couldn’t load the match.' });
        return;
      }
      retryTimer = setTimeout(() => void start(attempt + 1), wait);
    }
  }

  const page = typeof document === 'undefined' ? undefined : document;
  page?.addEventListener('visibilitychange', onVisibility);
  void start();
  return () => {
    lifetime.abort();
    page?.removeEventListener('visibilitychange', onVisibility);
    clearTimeout(retryTimer);
    clearTimeout(bannerTimer);
    clearTimeout(downTimer);
    const closing = socket;
    socket = undefined;
    closing?.close();
  };
}
