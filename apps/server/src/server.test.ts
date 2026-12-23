import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import WebSocket from 'ws';
import { loadConfig } from './config.js';
import { startServer, type RunningServer } from './server.js';

const validEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password',
  CORS_ORIGIN: 'http://localhost:3000',
  SIM_ENABLED: 'false',
};

let server: RunningServer | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
});

// Port 0 asks the operating system for any free port, so tests never clash.
async function start(env: Record<string, string | undefined> = validEnv): Promise<RunningServer> {
  server = await startServer({ ...loadConfig(env), port: 0 });
  return server;
}

interface OpenSocket {
  ws: WebSocket;
  closed: Promise<{ code: number; reason: string }>;
}

// Resolves once the upgrade succeeded ('open'). closed listens from the start, because the
// server may close the socket right after the handshake.
function openWebSocket(url: string, options: WebSocket.ClientOptions = {}): Promise<OpenSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    const closed = new Promise<{ code: number; reason: string }>((resolveClosed) => {
      ws.once('close', (code, reason) => resolveClosed({ code, reason: reason.toString() }));
    });
    ws.once('open', () => resolve({ ws, closed }));
    ws.on('error', reject);
  });
}

// Resolves with the HTTP status the server answered instead of upgrading.
function rejectedUpgradeStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
    ws.once('open', () => {
      ws.close();
      reject(new Error('expected the upgrade to be rejected'));
    });
    ws.on('error', reject);
  });
}

describe('HTTP server', () => {
  it('has no simulator when SIM_ENABLED=false (as in tests)', async () => {
    const running = await start();

    expect(running.simulator).toBeNull();
  });

  it('GET /api/health returns 200 with exactly {"status":"ok"}', async () => {
    const { port } = await start();

    const response = await fetch(`http://127.0.0.1:${port}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await response.text()).toBe('{"status":"ok"}');
  });

  it('returns 404 for unknown routes', async () => {
    const { port } = await start();

    const response = await fetch(`http://127.0.0.1:${port}/api/nope`);

    expect(response.status).toBe(404);
  });

  it('listens on 0.0.0.0, the host Render requires (Node would default to ::)', async () => {
    const listen = vi.spyOn(net.Server.prototype, 'listen');

    await start();

    expect(listen).toHaveBeenCalledWith(0, '0.0.0.0', expect.any(Function));
  });

  it('starts without LLM_API_KEY', async () => {
    const { port } = await start({ ...validEnv, LLM_API_KEY: '' });

    const response = await fetch(`http://127.0.0.1:${port}/api/health`);

    expect(response.status).toBe(200);
  });
});

describe('WebSocket upgrade', () => {
  // This file's DATABASE_URL is fake, so the match check after every handshake fails: the
  // server logs the error type and closes the socket with 1011. Each test waits for that
  // close (or for close()), so the log is written while console.error is mocked. Sockets
  // that stay open are tested on the test database (realtime/*.integration.test.ts).
  let consoleError: MockInstance<typeof console.error>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('serves HTTP and the WebSocket upgrade at /ws on the same port', async () => {
    const { port } = await start();

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    const { closed } = await openWebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    expect(health.status).toBe(200);
    expect((await closed).code).toBe(1011);
  });

  it('accepts any Origin, or none: test clients may send their own, and auth is by token', async () => {
    const { port } = await start();
    const url = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;

    for (const options of [
      { origin: 'https://unknown.example' },
      { origin: 'http://localhost:3000' },
      {},
    ]) {
      // Resolves only if the upgrade succeeded with this Origin.
      const { closed } = await openWebSocket(url, options);
      expect((await closed).code).toBe(1011);
    }
  });

  it('closes with 1011 when the database cannot answer the match check, logging no connection details', async () => {
    const { port } = await start();

    const { closed } = await openWebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);

    expect(await closed).toEqual({ code: 1011, reason: 'Server error' });
    expect(consoleError).toHaveBeenCalledTimes(1);
    const message: unknown = consoleError.mock.calls[0]?.[0];
    expect(message).toMatch(/^WebSocket connection failed: \w+/);
    // Nothing from the fake DATABASE_URL: user, password, host, port or database name.
    expect(message).not.toMatch(/user|pass|localhost|5432|krikbuzz/);
  });

  it('rejects upgrades on any other path with 404', async () => {
    const { port } = await start();

    expect(await rejectedUpgradeStatus(`ws://127.0.0.1:${port}/not-ws`)).toBe(404);
  });

  it('close() stops the server and closes open WebSocket connections', async () => {
    const running = await start();
    const { closed } = await openWebSocket(`ws://127.0.0.1:${running.port}/ws?matchId=demo`);

    await running.close();
    server = undefined;

    await closed;
    await expect(fetch(`http://127.0.0.1:${running.port}/api/health`)).rejects.toThrow();
  });
});
