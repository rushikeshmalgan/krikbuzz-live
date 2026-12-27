// The live feed through the real server (startServer): upgrade at /ws, connection handler,
// hub and simulator, on the local test database in TEST_DATABASE_URL.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import type { Simulator } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import { HEARTBEAT_MS } from './hub.js';

const testUrl = process.env.TEST_DATABASE_URL;

interface Fan {
  ws: WebSocket;
  messages: { text: string; isBinary: boolean }[];
  // The viewer counts this fan received, kept apart from the other messages.
  viewers: number[];
  closed: Promise<{ code: number; reason: string }>;
}

function toText(data: WebSocket.RawData): string {
  if (!Buffer.isBuffer(data)) {
    throw new Error('expected a Buffer (ws binaryType "nodebuffer")');
  }
  return data.toString('utf8');
}

describe.skipIf(testUrl === undefined || testUrl === '')(
  'live feed through startServer (TEST_DATABASE_URL)',
  () => {
    let pool: Pool;
    let running: RunningServer | undefined;
    const sockets: WebSocket[] = [];

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
      pool = createPool(testUrl ?? '');
      await resetTestDatabase(pool);
      await runMigrations(pool);
    });

    beforeEach(async () => {
      await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
         VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}'),
                ('other', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
      );
    });

    afterEach(async () => {
      for (const ws of sockets.splice(0)) {
        ws.terminate();
      }
      await running?.close();
      running = undefined;
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await pool?.end();
    });

    // The loop is on, so startServer wires simulator -> hub as in production, but its first
    // ball is 3 s away: the tests stop it at once and bowl with tick().
    async function serve(): Promise<{ server: RunningServer; simulator: Simulator }> {
      const config = loadConfig({ ...TEST_ENV, SIM_ENABLED: 'true', SIM_INTERVAL_MS: '3000' });
      const server = await startServer({ ...config, databaseUrl: testUrl ?? '', port: 0 });
      running = server;
      const { simulator } = server;
      if (simulator === null) {
        throw new Error('expected a simulator with SIM_ENABLED=true');
      }
      await simulator.stop();
      return { server, simulator };
    }

    function fan(port: number, query: string, options: WebSocket.ClientOptions = {}): Fan {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`, options);
      sockets.push(ws);
      const messages: Fan['messages'] = [];
      const viewers: number[] = [];
      ws.on('message', (data, isBinary) => {
        const text = toText(data);
        const frame = JSON.parse(text) as { type: string; count?: number };
        if (frame.type === 'viewers') {
          viewers.push(frame.count ?? -1);
          return;
        }
        messages.push({ text, isBinary });
      });
      ws.on('error', () => undefined);
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
      });
      return { ws, messages, viewers, closed };
    }

    it('sends each ball once to every fan of the match, exactly as the REST feed has it', async () => {
      const { server, simulator } = await serve();
      const fans = [0, 1, 2].map(() => fan(server.port, 'matchId=demo&since=0'));
      const outsider = fan(server.port, 'matchId=other');
      await vi.waitFor(() => {
        expect(server.hub.fanCount('demo')).toBe(3);
        expect(server.hub.fanCount('other')).toBe(1);
        for (const each of fans) {
          expect(each.messages).toHaveLength(1);
          expect(JSON.parse(each.messages[0]?.text ?? 'null')).toEqual({
            type: 'replay_done',
            count: 0,
          });
        }
      });

      await simulator.tick();
      await simulator.tick();
      await vi.waitFor(() => {
        for (const each of fans) {
          expect(each.messages).toHaveLength(3);
        }
      });

      const response = await fetch(
        `http://127.0.0.1:${server.port}/api/matches/demo/balls?since=0`,
      );
      const { balls } = (await response.json()) as { balls: object[] };
      expect(balls).toHaveLength(2);
      // Each frame is the REST ball plus "type" and the server's sentAt.
      const expected = balls.map((ball) => ({
        type: 'ball',
        ...ball,
        sentAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as unknown,
      }));
      const received = fans.map((each) =>
        each.messages.slice(1).map((message) => JSON.parse(message.text) as Record<string, string>),
      );
      for (const [i, each] of fans.entries()) {
        expect(received[i]).toEqual(expected);
        // Text frames: a browser would hand a binary frame to the page as a Blob.
        expect(each.messages.every((message) => !message.isBinary)).toBe(true);
      }
      for (const frame of received.flat()) {
        // Sent after the ball was bowled, on the same (server) clock.
        expect(Date.parse(frame.sentAt ?? '')).toBeGreaterThanOrEqual(
          Date.parse(frame.createdAt ?? ''),
        );
      }
      // One frame per ball: every fan got the same sentAt for the same ball.
      expect(
        new Set(received.map((frames) => frames.map((frame) => frame.sentAt).join())).size,
      ).toBe(1);
      expect(outsider.messages).toEqual([]);
    });

    it('replays the balls a reconnecting fan missed (seq > since), then sends the live ones, each once and in order', async () => {
      const { server, simulator } = await serve();
      // Six balls while the fan was away.
      for (let i = 0; i < 6; i += 1) {
        await simulator.tick();
      }

      // It had seen up to ball 3, so it reconnects with since=3.
      const back = fan(server.port, 'matchId=demo&since=3');
      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));
      // Two live balls at once: they may come while the replay is still sending the backlog.
      await simulator.tick();
      await simulator.tick();

      // Only ball frames: an over that ends now also sends over_scored and leaderboard.
      const ballFrames = () =>
        back.messages
          .map((message) => JSON.parse(message.text) as { type: string; seq: number })
          .filter((frame) => frame.type === 'ball');
      await vi.waitFor(() => expect(ballFrames()).toHaveLength(5));
      expect(ballFrames().map((frame) => frame.seq)).toEqual([4, 5, 6, 7, 8]);

      // Each is the REST ball plus "type" and sentAt, the replayed ones like the live ones.
      const response = await fetch(
        `http://127.0.0.1:${server.port}/api/matches/demo/balls?since=3`,
      );
      const { balls } = (await response.json()) as { balls: object[] };
      expect(ballFrames()).toEqual(
        balls.map((ball) => ({
          type: 'ball',
          ...ball,
          sentAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as unknown,
        })),
      );

      // And no ball comes twice later on (from the replay's buffer).
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(ballFrames()).toHaveLength(5);
      // Either live tick may have joined the buffer before the replay flushed.
      const frames = back.messages.map(({ text }) => JSON.parse(text) as { type: string });
      const boundary = frames.findIndex((frame) => frame.type === 'replay_done');
      const count = frames.slice(0, boundary).filter((frame) => frame.type === 'ball').length;
      expect(count).toBeGreaterThanOrEqual(3);
      expect(frames.filter((frame) => frame.type === 'replay_done')).toEqual([
        { type: 'replay_done', count },
      ]);
    });

    it('exposes the fan count per match, which falls when fans leave', async () => {
      const { server } = await serve();
      const first = fan(server.port, 'matchId=demo');
      fan(server.port, 'matchId=demo');
      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(2));

      first.ws.close();
      await first.closed;

      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(1));
    });

    // 15 s, not the default 5: slow or battery-powered machines; it checks correctness, not speed.
    it('viewers: a burst of 50 fans ends on 50 for everyone, falls as they leave, and GET /api/matches agrees', async () => {
      const { server } = await serve();
      const viewersInList = async (): Promise<number | undefined> => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/matches`);
        const list = (await response.json()) as { id: string; viewers: number }[];
        return list.find((match) => match.id === 'demo')?.viewers;
      };
      const fans = Array.from({ length: 50 }, () => fan(server.port, 'matchId=demo&since=0'));
      const outsider = fan(server.port, 'matchId=other');
      // Leading message at once, then at most one per 2 s: the last one each fan has is 50.
      await vi.waitFor(
        () => {
          for (const each of fans) {
            expect(each.viewers.at(-1)).toBe(50);
          }
        },
        { timeout: 6000, interval: 100 },
      );
      expect(Math.max(...fans.map((each) => each.viewers.length))).toBeLessThanOrEqual(3);
      expect(outsider.viewers.at(-1)).toBe(1);
      expect(await viewersInList()).toBe(50);

      // 49 leave (one of them twice: terminate, then its close event).
      for (const each of fans.slice(1)) {
        each.ws.terminate();
      }
      await vi.waitFor(() => expect(fans[0]?.viewers.at(-1)).toBe(1), { timeout: 6000 });
      expect(await viewersInList()).toBe(1);
      expect(outsider.viewers.at(-1)).toBe(1);
    }, 15_000);

    it('closes with 4000 for bad parameters and 4004 for an unknown match', async () => {
      const { server } = await serve();

      const noMatch = fan(server.port, 'since=0');
      const unknown = fan(server.port, 'matchId=nope');

      expect(await noMatch.closed).toEqual({ code: 4000, reason: 'matchId is required' });
      expect(await unknown.closed).toEqual({ code: 4004, reason: 'Unknown match' });
    });

    it('close() ends every fan connection at once (1006: no close frame, no waiting)', async () => {
      const { server } = await serve();
      const a = fan(server.port, 'matchId=demo');
      const b = fan(server.port, 'matchId=other');
      await vi.waitFor(() => {
        expect(server.hub.fanCount('demo')).toBe(1);
        expect(server.hub.fanCount('other')).toBe(1);
      });

      await server.close();
      running = undefined;

      expect((await a.closed).code).toBe(1006);
      expect((await b.closed).code).toBe(1006);
    });

    it('pings every 5 s and drops a fan that never answers (the server runs the heartbeat)', async () => {
      // Only setInterval is faked: the hub's heartbeat uses it, while ws, pg and the
      // simulator use setTimeout, which stays real.
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { server } = await serve();
      const silent = fan(server.port, 'matchId=demo', { autoPong: false });
      const answering = fan(server.port, 'matchId=demo');
      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(2));

      // First round: both fans pinged. Then real time for the answering fan's pong.
      vi.advanceTimersByTime(HEARTBEAT_MS);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(server.hub.fanCount('demo')).toBe(2);
      vi.advanceTimersByTime(HEARTBEAT_MS);

      expect((await silent.closed).code).toBe(1006);
      expect(server.hub.fanCount('demo')).toBe(1);
      expect(answering.ws.readyState).toBe(WebSocket.OPEN);
    });

    it('closes a fan that sends a message over 4 KiB with 1009; the others keep their feed', async () => {
      const { server, simulator } = await serve();
      const chatty = fan(server.port, 'matchId=demo');
      const quiet = fan(server.port, 'matchId=demo');
      await vi.waitFor(() => expect(server.hub.fanCount('demo')).toBe(2));

      // Exactly 4 KiB is allowed (and ignored: fans have nothing to send).
      chatty.ws.send('x'.repeat(4096));
      await simulator.tick();
      await vi.waitFor(() => expect(chatty.messages).toHaveLength(1));

      chatty.ws.send('x'.repeat(4097));

      expect((await chatty.closed).code).toBe(1009);
      await simulator.tick();
      await vi.waitFor(() => expect(quiet.messages).toHaveLength(2));
      const health = await fetch(`http://127.0.0.1:${server.port}/api/health`);
      expect(health.status).toBe(200);
    });
  },
);
