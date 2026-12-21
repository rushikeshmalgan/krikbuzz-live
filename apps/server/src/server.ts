import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import type { Config } from './config.js';

export const WS_PATH = '/ws';

export interface RunningServer {
  // The port actually in use (useful when the config asked for port 0 = "any free port").
  port: number;
  close: () => Promise<void>;
}

// Answers a refused upgrade with a plain HTTP response and closes the socket.
function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// Starts one HTTP server that serves both Express routes and the WebSocket upgrade
// at /ws on the same port.
export function startServer(config: Config): Promise<RunningServer> {
  const app = createApp();
  const httpServer = createServer(app);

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
  }

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.port, () => {
      httpServer.off('error', reject);
      const address = httpServer.address();
      const port = typeof address === 'object' && address !== null ? address.port : config.port;
      resolve({ port, close });
    });
  });
}
