import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
    const app = createApp();

    expect(typeof app).toBe('function');
    expect(listen).not.toHaveBeenCalled();
  });
});
