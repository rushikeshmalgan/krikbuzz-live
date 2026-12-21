// LOG_PROXY_CHAIN: a temporary deploy diagnostic. It tells us how many proxies add
// themselves to X-Forwarded-For on Render, without ever logging an IP address.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { startServer, type RunningServer } from '../server.js';
import { TEST_ENV } from '../testing/env.js';
import { countForwardedFor } from './proxy-chain.js';

describe('countForwardedFor', () => {
  it.each([
    [undefined, 0],
    ['', 0],
    ['203.0.113.7', 1],
    ['203.0.113.7, 198.51.100.1', 2],
    ['203.0.113.7,198.51.100.1, 10.0.0.1', 3],
    ['203.0.113.7, , 10.0.0.1', 2],
  ])('counts %j as %i entries', (header, expected) => {
    expect(countForwardedFor(header)).toBe(expected);
  });
});

describe('LOG_PROXY_CHAIN', () => {
  let server: RunningServer | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.close();
    server = undefined;
  });

  async function login(env: Record<string, string>): Promise<void> {
    server = await startServer({ ...loadConfig({ ...TEST_ENV, ...env }), port: 0 });
    await fetch(`http://127.0.0.1:${server.port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7, 10.9.8.7' },
      body: '{}',
    });
  }

  it('logs the entry count and the hop setting for auth requests, never an address', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await login({ LOG_PROXY_CHAIN: 'true' });

    expect(log).toHaveBeenCalledTimes(1);
    const message = String(log.mock.calls[0]?.[0]);
    expect(message).toBe('proxy chain: X-Forwarded-For has 2 entries; TRUST_PROXY_HOPS=1');
    expect(message).not.toContain('203.0.113.7');
  });

  it('logs nothing when it is off (the default)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await login({});

    expect(log).not.toHaveBeenCalled();
  });
});
