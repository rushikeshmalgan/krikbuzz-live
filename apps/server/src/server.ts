import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import type { Config } from './config.js';
import { createPool } from './db/pool.js';
import { DEMO_MATCH } from './db/seed.js';
import { createSimulator, type Simulator } from './sim/simulator.js';

export const WS_PATH = '/ws';
// Render's docs: a web service must bind to 0.0.0.0. Without a host, Node binds to ::.
export const LISTEN_HOST = '0.0.0.0';

export interface RunningServer {
  // The port actually in use (useful when the config asked for port 0 = "any free port").
  port: number;
  // The demo match's ball loop; null when SIM_ENABLED=false. The WebSocket hub (T-007)
  // and commentary (T-014) subscribe with simulator.onBall.
  simulator: Simulator | null;
  close: () => Promise<void>;
}

// Answers a refused upgrade with a plain HTTP response and closes the socket.
function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// Starts one HTTP server that serves both Express routes and the WebSocket upgrade
// at /ws on the same port.
export function startServer(config: Config): Promise<RunningServer> {
  // The pool connects lazily: no database connection is made until the first query.
  const pool = createPool(config.databaseUrl);
  const app = createApp({ config, pool });
  const httpServer = createServer(app);

  // Bowls for the demo match whether or not anyone is connected. Each tick checks the
  // match status in the database, so /simulate stop and start work through the row.
  const simulator = config.simulator.enabled
    ? createSimulator({ pool, matchId: DEMO_MATCH.id, intervalMs: config.simulator.intervalMs })
    : null;

  // noServer: ws does not attach to the HTTP server itself; we decide below
  // which upgrade requests it gets.
  const wss = new WebSocketServer({ noServer: true });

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
      // Rooms, replay and heartbeat are added in T-007 by listening for this event.
      wss.emit('connection', ws, request);
    });
  });

  async function close(): Promise<void> {
    // First: no new ball may start, and a ball in progress finishes before the pool closes.
    await simulator?.stop();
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
      // Only once the port is ours: a server that failed to start must not bowl.
      simulator?.start();
      resolve({ port, simulator, close });
    });
  });
}
