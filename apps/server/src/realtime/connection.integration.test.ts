// The connection handler on a real WebSocket server and the local test database in
// TEST_DATABASE_URL. Without TEST_DATABASE_URL these tests are reported as skipped.
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { createConnectionHandler, type ReplayFn } from './connection.js';
import { createHub, type FanConnection, type Hub } from './hub.js';

const testUrl = process.env.TEST_DATABASE_URL;

interface Closed {
  code: number;
  reason: string;
}

interface Client {
  ws: WebSocket;
  opened: Promise<void>;
  closed: Promise<Closed>;
}

interface ReplayCall {
  connection: FanConnection;
  matchId: string;
  since: number | null;
  fansAtCall: number;
}

describe.skipIf(testUrl === undefined || testUrl === '')(
  'WebSocket connection handler (TEST_DATABASE_URL)',
  () => {
    let pool: Pool;
    let wss: WebSocketServer | undefined;
    let hub: Hub;
    const clients: WebSocket[] = [];

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
      pool = createPool(testUrl ?? '');
      await resetTestDatabase(pool);
      await runMigrations(pool);
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
                ('other', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
      );
    });

    afterEach(async () => {
      for (const ws of clients.splice(0)) {
        ws.terminate();
      }
      hub.stop();
      if (wss !== undefined) {
        for (const socket of wss.clients) {
          socket.terminate();
        }
        const closing = wss;
        await new Promise<void>((resolve) => {
          closing.close(() => resolve());
        });
        wss = undefined;
      }
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await pool?.end();
    });

    // A WebSocket server whose connections go to the handler under test. Returns its URL.
    async function serve(
      options: { replay?: ReplayFn; pool?: Pool; heartbeatMs?: number } = {},
    ): Promise<string> {
      hub = createHub(
        options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs },
      );
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      wss = server;
      server.on(
        'connection',
        createConnectionHandler({
          pool: options.pool ?? pool,
          hub,
          replay: options.replay ?? (() => Promise.resolve()),
        }),
      );
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const { port } = server.address() as AddressInfo;
      return `ws://127.0.0.1:${port}/ws`;
    }

    // Listens for the close from the start, so a close right after the handshake is not missed.
    function connect(url: string, options: WebSocket.ClientOptions = {}): Client {
      const ws = new WebSocket(url, options);
      clients.push(ws);
      const opened = new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.on('error', reject);
      });
      const closed = new Promise<Closed>((resolve) => {
        ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
      });
      return { ws, opened, closed };
    }

    // A replay that only records how it was called, and how many fans the room had then.
    function recordingReplay(calls: ReplayCall[]): ReplayFn {
      return (connection, matchId, since) => {
        calls.push({ connection, matchId, since, fansAtCall: hub.fanCount(matchId) });
        return Promise.resolve();
      };
    }

    it('closes with 4000 and says why when matchId is missing', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });

      const client = connect(`${url}?since=5`);

      expect(await client.closed).toEqual({ code: 4000, reason: 'matchId is required' });
      expect(calls).toEqual([]);
    });

    it('closes with 4000 when since is not a non-negative integer', async () => {
      const url = await serve();

      const client = connect(`${url}?matchId=demo&since=-1`);

      expect(await client.closed).toEqual({
        code: 4000,
        reason: 'since must be a non-negative integer',
      });
    });

    it('closes with 4004 for a match that does not exist', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });

      const client = connect(`${url}?matchId=nope&since=5`);

      expect(await client.closed).toEqual({ code: 4004, reason: 'Unknown match' });
      expect(calls).toEqual([]);
      expect(hub.fanCount('nope')).toBe(0);
    });

    it('joins the match room, then calls replayMissed once with the connection, matchId and since', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });

      const client = connect(`${url}?matchId=demo&since=5`);
      await client.opened;
      await vi.waitFor(() => expect(calls).toHaveLength(1));

      // fansAtCall 1: the fan was already in the room when the replay started.
      expect(calls[0]).toMatchObject({ matchId: 'demo', since: 5, fansAtCall: 1 });
      expect(calls[0]?.connection).toMatchObject({
        matchId: 'demo',
        since: 5,
        alive: true,
        lastSentSeq: 0,
      });
      expect(hub.fanCount('demo')).toBe(1);
      expect(hub.fanCount('other')).toBe(0);
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
    });

    it('passes since = null when the client sent none', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });

      connect(`${url}?matchId=demo`);
      await vi.waitFor(() => expect(calls).toHaveLength(1));

      expect(calls[0]).toMatchObject({ matchId: 'demo', since: null });
    });

    it('leaves the room when the fan disconnects', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });
      const client = connect(`${url}?matchId=demo`);
      await vi.waitFor(() => expect(calls).toHaveLength(1));

      client.ws.close();
      await client.closed;

      await vi.waitFor(() => expect(hub.fanCount('demo')).toBe(0));
    });

    it('marks the connection alive again when the pong comes back', async () => {
      const calls: ReplayCall[] = [];
      const url = await serve({ replay: recordingReplay(calls) });
      connect(`${url}?matchId=demo`);
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const connection = calls[0]?.connection;

      hub.heartbeat();
      expect(connection?.alive).toBe(false);

      await vi.waitFor(() => expect(connection?.alive).toBe(true));
    });

    it('the heartbeat drops a fan that never answers pings and keeps one that does', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const url = await serve({ heartbeatMs: 100 });
      const answering = connect(`${url}?matchId=demo`);
      const silent = connect(`${url}?matchId=demo`, { autoPong: false });
      await vi.waitFor(() => expect(hub.fanCount('demo')).toBe(2));

      hub.start();

      // 1006: the server ended the TCP connection without a close frame.
      expect((await silent.closed).code).toBe(1006);
      expect(hub.fanCount('demo')).toBe(1);
      expect(answering.ws.readyState).toBe(WebSocket.OPEN);
      expect(warn).toHaveBeenCalledWith('WebSocket fan dropped (no pong): match demo');
    });

    it('closes with 1011 when the replay fails, logging only the error type', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const url = await serve({
        replay: () => Promise.reject(new Error('backlog query failed for user "secret"')),
      });

      const client = connect(`${url}?matchId=demo&since=5`);

      expect(await client.closed).toEqual({ code: 1011, reason: 'Server error' });
      await vi.waitFor(() => expect(hub.fanCount('demo')).toBe(0));
      expect(error).toHaveBeenCalledWith('WebSocket connection failed: Error');
    });

    it('closes with 1011 when the database cannot answer the match check, logging no details', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const calls: ReplayCall[] = [];
      const failing = {
        query: () =>
          Promise.reject(
            Object.assign(new Error('password authentication failed for user "secret"'), {
              code: '28P01',
            }),
          ),
      } as unknown as Pool;
      const url = await serve({ pool: failing, replay: recordingReplay(calls) });

      const client = connect(`${url}?matchId=demo`);

      expect(await client.closed).toEqual({ code: 1011, reason: 'Server error' });
      expect(error).toHaveBeenCalledWith('WebSocket connection failed: Error 28P01');
      expect(calls).toEqual([]);
    });

    it('does not join when the fan left while the database was answering', async () => {
      const calls: ReplayCall[] = [];
      let answer: ((result: { rows: unknown[] }) => void) | undefined;
      const slow = {
        query: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      } as unknown as Pool;
      const url = await serve({ pool: slow, replay: recordingReplay(calls) });
      const client = connect(`${url}?matchId=demo`);
      await client.opened;
      await vi.waitFor(() => expect(answer).toBeDefined());

      client.ws.close();
      await client.closed;
      await vi.waitFor(() => expect(wss?.clients.size).toBe(0));
      answer?.({ rows: [{ exists: 1 }] });
      // Let the handler finish: its remaining steps run before the next setImmediate.
      await new Promise((resolve) => setImmediate(resolve));

      expect(calls).toEqual([]);
      expect(hub.fanCount('demo')).toBe(0);
    });

    it('a malformed frame closes only that socket (1007); the server keeps accepting fans', async () => {
      const url = await serve();
      const client = connect(`${url}?matchId=demo`);
      await client.opened;

      // Invalid UTF-8 in a text frame. Without an 'error' listener on the server's socket,
      // this would be an uncaught exception that ends the process.
      client.ws.send(Buffer.from([0xff, 0xfe, 0xfd]), { binary: false });

      expect((await client.closed).code).toBe(1007);
      const next = connect(`${url}?matchId=demo`);
      await next.opened;
      await vi.waitFor(() => expect(hub.fanCount('demo')).toBe(1));
    });
  },
);
