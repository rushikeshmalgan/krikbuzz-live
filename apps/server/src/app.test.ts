import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_ENV } from './testing/env.js';

describe('importing the Express app', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 30 s instead of the default 5 s: the test imports the whole server cold, which takes
  // about 3.5 s on its own and timed out once on a busy machine (23 Dec).
  it('does not start an HTTP listener', { timeout: 30_000 }, async () => {
    // Every HTTP server listens through net.Server.prototype.listen, so spying on it
    // catches any listener started as a side effect of importing these modules.
    const listen = vi.spyOn(net.Server.prototype, 'listen');

    const { createApp } = await import('./app.js');
    await import('./server.js');
    const { loadConfig } = await import('./config.js');
    const { createPool } = await import('./db/pool.js');
    const { createHub } = await import('./realtime/hub.js');
    const { createModerator } = await import('./chat/moderation.js');
    const config = loadConfig(TEST_ENV);
    const pool = createPool(config.databaseUrl); // pg pools connect lazily
    const app = createApp({ config, pool, hub: createHub(), moderator: createModerator() });

    expect(typeof app).toBe('function');
    expect(listen).not.toHaveBeenCalled();
    await pool.end();
  });
});
