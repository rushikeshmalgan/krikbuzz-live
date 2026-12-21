import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { loadConfig } from './config.js';
import { startServer, type RunningServer } from './server.js';

const validEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password',
  CORS_ORIGIN: 'http://localhost:3000',
};

let server: RunningServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

// Port 0 asks the operating system for any free port, so tests never clash.
async function start(env: Record<string, string | undefined> = validEnv): Promise<RunningServer> {
  server = await startServer({ ...loadConfig(env), port: 0 });
  return server;
}

function openWebSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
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
