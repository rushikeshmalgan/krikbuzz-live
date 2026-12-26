import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { createAsker } from './ai/ask.js';
import { createCommentator } from './ai/commentary.js';
import { backOffOn429, createLlmLimiter, type LlmLimiter } from './ai/limiter.js';
import { loadFacts } from './ai/facts.js';
import { createProvider, type LlmProvider } from './ai/provider.js';
import { createApp } from './app.js';
import { createLlmModerator } from './chat/llm-moderator.js';
import { createModerator, type Moderator } from './chat/moderation.js';
import type { Config } from './config.js';
import { createPool } from './db/pool.js';
import { DEMO_MATCH } from './db/seed.js';
import { createLeaderboardCache, leaderboardFor } from './predictions/leaderboard.js';
import { scoredOverMessages } from './predictions/live.js';
import { scoreInStatement, scoreOver } from './predictions/score-over.js';
import { createConnectionHandler } from './realtime/connection.js';
import { createHub, type Hub } from './realtime/hub.js';
import { matchStatusMessage } from './realtime/match-status.js';
import { createSimulator, type Simulator } from './sim/simulator.js';

export const WS_PATH = '/ws';
// Fans send nothing over the WebSocket (chat is a REST POST), so a small limit costs
// nothing. Without it ws would accept, and hold in memory, messages of up to 100 MiB.
export const MAX_CLIENT_MESSAGE_BYTES = 4 * 1024;
// Render's docs: a web service must bind to 0.0.0.0. Without a host, Node binds to ::.
export const LISTEN_HOST = '0.0.0.0';

export interface RunningServer {
  // The port actually in use (useful when the config asked for port 0 = "any free port").
  port: number;
  // The demo match's ball loop; null when SIM_ENABLED=false. The WebSocket hub and
  // commentary (T-014) subscribe with simulator.onBall.
  simulator: Simulator | null;
  // Match rooms and the connected-fan count per match (hub.fanCount).
  hub: Hub;
  close: () => Promise<void>;
}

// Answers a refused upgrade with a plain HTTP response and closes the socket.
function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export interface ServerOptions {
  // The LLM behind AI commentary, Ask and the chat check. Default: the one LLM_PROVIDER,
  // LLM_MODEL and LLM_API_KEY configure, or none without a key (null: every AI feature uses
  // its fallback). Tests pass a fake.
  llm?: LlmProvider | null;
  // Chat moderation. Default: defaultModerator below. Tests pass a fake.
  moderator?: Moderator;
  // The web app's static export to serve on the same origin (http/web-app.ts). index.ts passes
  // it when the web app is built; tests leave it out and get the API alone.
  webDir?: string | null;
}

// The word list, then, when an LLM is configured, the LLM check (chat/llm-moderator.ts) within
// the shared LLM limit. Without an LLM, the word list alone.
function defaultModerator(llm: LlmProvider | null, limiter: LlmLimiter): Moderator {
  if (llm === null) {
    return createModerator();
  }
  return createModerator({ llm: createLlmModerator({ provider: llm, limiter }) });
}

// Starts one HTTP server that serves both Express routes and the WebSocket upgrade
// at /ws on the same port.
export function startServer(config: Config, options: ServerOptions = {}): Promise<RunningServer> {
  // One LLM limit for AI commentary, Ask and the chat check (ai/limiter.ts), and one provider
  // for all three, so a 429 that any of them gets pauses them all for 60 s.
  const limiter = createLlmLimiter({
    perMinute: config.llmMaxPerMinute,
    perDay: config.llmDailyBudget,
  });
  const provider = options.llm === undefined ? createProvider(config.llm) : options.llm;
  const llm = provider === null ? null : backOffOn429(provider, limiter);
  const moderator = options.moderator ?? defaultModerator(llm, limiter);
  // The pool connects lazily: no database connection is made until the first query.
  const pool = createPool(config.databaseUrl);
  // Before the app: chat broadcasts through it. Its heartbeat starts only once we listen.
  const hub = createHub();
  const asker = createAsker({
    loadFacts: (matchId) => loadFacts(pool, matchId, config.simulator),
    provider: llm,
    limiter,
  });
  // One board in memory per match, for GET /leaderboard and the live message alike; the
  // scored-over listener below clears it (predictions/leaderboard.ts).
  const leaderboard = createLeaderboardCache((matchId) => leaderboardFor(pool, matchId));
  const app = createApp({
    config,
    pool,
    hub,
    moderator,
    asker,
    leaderboard,
    webDir: options.webDir ?? null,
  });
  const httpServer = createServer(app);

  // Bowls for the demo match whether or not anyone is connected. Each tick checks the
  // match status in the database, so /simulate stop and start work through the row. Each
  // over is scored with its last ball (T-010): usually in that ball's own statement, else
  // inside the transaction of the locked path.
  const simulator = config.simulator.enabled
    ? createSimulator({
        pool,
        matchId: DEMO_MATCH.id,
        intervalMs: config.simulator.intervalMs,
        onOverComplete: scoreOver,
        scoreInStatement,
        breaks: config.simulator,
      })
    : null;

  // AI commentary (T-014): while fans are watching, AI lines replace the balls' template lines
  // later, a batch of balls a call, within the shared limit: every ball if it allows, else big
  // moments first. Its listener returns at once.
  const commentator = createCommentator({
    pool,
    hub,
    provider: llm,
    limiter,
    ballIntervalMs: config.simulator.intervalMs,
    teams: [DEMO_MATCH.teamA, DEMO_MATCH.teamB],
  });

  // onBall listeners run after the ball's COMMIT, so fans never hear of a ball the
  // database does not have. In this order: match_status "live" if the ball ends a break,
  // the ball, then (after an over's last ball) over_scored, match_status if the ball starts a
  // break, and the leaderboard (after its query), then the commentary call starts.
  simulator?.onBall((event) => {
    if (event.resumed) {
      hub.broadcast(event.ball.matchId, matchStatusMessage(null));
    }
    hub.broadcastBall(event.ball);
  });
  simulator?.onBall(scoredOverMessages({ hub, leaderboard }));
  simulator?.onBall((event) => {
    if (event.breakAfter !== null) {
      hub.broadcast(event.ball.matchId, matchStatusMessage(event.breakAfter));
    }
  });
  simulator?.onBall(commentator.onBall);

  // noServer: ws does not attach to the HTTP server itself; we decide below which upgrade
  // requests it gets. perMessageDeflate is off (also the ws default) on purpose: it would
  // compress every ball once per fan, undoing the one-serialisation-per-ball design.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  wss.on('connection', createConnectionHandler({ pool, hub }));

  httpServer.on('upgrade', (request, socket, head) => {
    // A socket error before the handshake finishes must not crash the process.
    const onSocketError = (): void => {
      socket.destroy();
    };
    socket.on('error', onSocketError);

    // req.url is only a path ("/ws?matchId=demo"), so URL.parse needs a dummy base.
    const url = URL.parse(request.url ?? '', 'http://localhost');
    if (url === null) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== WS_PATH) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    socket.off('error', onSocketError);
    wss.handleUpgrade(request, socket, head, (ws) => {
      // realtime/connection.ts takes over: query check, match check, room, replay.
      wss.emit('connection', ws, request);
    });
  });

  async function close(): Promise<void> {
    hub.stop();
    // No new ball may start, and a ball in progress finishes before the pool closes.
    await simulator?.stop();
    // Cancels the commentary calls in progress, so none writes to a closed pool.
    await commentator.stop();
    // Existing WebSocket connections keep a server open, so end them first.
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve, reject) => {
      wss.close((error) => (error ? reject(error) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
      // Idle keep-alive HTTP connections would otherwise delay close().
      httpServer.closeIdleConnections();
    });
    // Last, once no request can still be using it.
    await pool.end();
  }

  return new Promise((resolve, reject) => {
    // e.g. the port is already in use: release the pool and report the error.
    const onListenError = (error: Error): void => {
      void pool.end();
      reject(error);
    };
    httpServer.once('error', onListenError);
    httpServer.listen(config.port, LISTEN_HOST, () => {
      httpServer.off('error', onListenError);
      const address = httpServer.address();
      const port = typeof address === 'object' && address !== null ? address.port : config.port;
      // Only once the port is ours: a server that failed to start must not bowl or ping.
      hub.start();
      simulator?.start();
      resolve({ port, simulator, hub, close });
    });
  });
}
