import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_ENV } from './testing/env.js';

describe('importing the Express app', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not start an HTTP listener', async () => {
    // Every HTTP server listens through net.Server.prototype.listen, so spying on it
    // catches any listener started as a side effect of importing these modules.
    const listen = vi.spyOn(net.Server.prototype, 'listen');

    const { createApp } = await import('./app.js');
    await import('./server.js');
    const { loadConfig } = await import('./config.js');
    const { createPool } = await import('./db/pool.js');
    const config = loadConfig(TEST_ENV);
    const pool = createPool(config.databaseUrl); // pg pools connect lazily
    const app = createApp({ config, pool });

    expect(typeof app).toBe('function');
    expect(listen).not.toHaveBeenCalled();
    await pool.end();
  });
});
