import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

function openWebSocket(url: string, options: WebSocket.ClientOptions = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    ws.once('open', () => resolve(ws));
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
  it('serves HTTP and the WebSocket upgrade at /ws on the same port', async () => {
    const { port } = await start();

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    const ws = await openWebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    expect(health.status).toBe(200);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('accepts any Origin, or none: test clients may send their own, and auth is by token', async () => {
    const { port } = await start();
    const url = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;

    const unknownOrigin = await openWebSocket(url, { origin: 'https://unknown.example' });
    const allowedOrigin = await openWebSocket(url, { origin: 'http://localhost:3000' });
    const noOrigin = await openWebSocket(url);

    for (const ws of [unknownOrigin, allowedOrigin, noOrigin]) {
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    }
  });

  it('rejects upgrades on any other path with 404', async () => {
    const { port } = await start();

    expect(await rejectedUpgradeStatus(`ws://127.0.0.1:${port}/not-ws`)).toBe(404);
  });

  it('close() stops the server and closes open WebSocket connections', async () => {
    const running = await start();
    const ws = await openWebSocket(`ws://127.0.0.1:${running.port}/ws`);
    const closed = new Promise((resolve) => ws.once('close', resolve));

    await running.close();
    server = undefined;

    await closed;
    await expect(fetch(`http://127.0.0.1:${running.port}/api/health`)).rejects.toThrow();
  });
});
