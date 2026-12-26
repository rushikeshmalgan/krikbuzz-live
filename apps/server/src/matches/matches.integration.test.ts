// GET /api/matches, GET /api/matches/:id/balls and POST /api/matches/:id/simulate
// against the local test database in TEST_DATABASE_URL. The server's own loop is off
// (SIM_ENABLED=false in TEST_ENV); the tests bowl balls with their own simulator.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signAccessToken } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { startServer, type RunningServer } from '../server.js';
import type { Outcome } from '../sim/engine.js';
import { createSimulator, type Simulator } from '../sim/simulator.js';
import { TEST_ENV } from '../testing/env.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import type { Ball, MatchSummary } from './views.js';

const testUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(testUrl === undefined || testUrl === '')(
  'matches routes (TEST_DATABASE_URL)',
  () => {
    // With breaks set (the defaults until 25 Dec), so the tests below can see them.
    const config = {
      ...loadConfig({ ...TEST_ENV, PRE_MATCH_MS: '20000', INNINGS_BREAK_MS: '10000' }),
      databaseUrl: testUrl ?? '',
      port: 0,
    };
    const admin = signAccessToken(
      { id: '00000000-0000-4000-8000-000000000001', role: 'admin' },
      TEST_ENV.JWT_SECRET,
    );
    let pool: Pool;
    let server: RunningServer;

    beforeAll(async () => {
      assertSafeTestDatabaseUrl(config.databaseUrl, process.env.DATABASE_URL);
      pool = createPool(config.databaseUrl);
      await resetTestDatabase(pool);
      await runMigrations(pool);
      server = await startServer(config);
    });

    afterAll(async () => {
      await server?.close();
      await pool?.end();
    });

    beforeEach(async () => {
      await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
      await pool.query(
        `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ('demo', 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
      );
    });

    // Bowls the given outcomes in order on match 'demo'.
    async function bowl(outcomes: Outcome[]): Promise<void> {
      const queue = [...outcomes];
      const sim: Simulator = createSimulator({
        pool,
        matchId: 'demo',
        intervalMs: 2500,
        chooseOutcome: () => queue.shift() ?? { kind: 'runs', runs: 0 },
      });
      for (let i = 0; i < outcomes.length; i += 1) {
        await sim.tick();
      }
    }

    async function call(
      method: 'GET' | 'POST',
      path: string,
      { token, body }: { token?: string; body?: unknown } = {},
    ): Promise<{ status: number; body: unknown }> {
      const headers: Record<string, string> = {};
      if (token !== undefined) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }

    const dot: Outcome = { kind: 'runs', runs: 0 };
    const four: Outcome = { kind: 'runs', runs: 4 };
    const wide: Outcome = { kind: 'wide' };
    const wicket: Outcome = { kind: 'wicket' };

    describe('GET /api/matches', () => {
      it('answers 200 with a bare array of match summaries (a new cycle: 0/0, no target)', async () => {
        const result = await call('GET', '/api/matches');

        expect(result).toEqual({
          status: 200,
          body: [
            {
              id: 'demo',
              teamA: 'India',
              teamB: 'Australia',
              status: 'live',
              resumesAt: null,
              cycle: 1,
              innings: 1,
              battingTeam: 'India',
              score: { runs: 0, wickets: 0, overs: '0.0', runRate: null },
              target: null,
              lastSeq: 0,
              viewers: 0,
            },
          ],
        });
      });

      // The server runs with the breaks set above: PRE_MATCH_MS 20 s, INNINGS_BREAK_MS 10 s.
      async function lastBallAt(): Promise<number> {
        const { rows } = await pool.query<{ created_at: Date }>(
          "SELECT created_at FROM balls WHERE match_id = 'demo' ORDER BY seq DESC LIMIT 1",
        );
        return rows[0]?.created_at.getTime() ?? Number.NaN;
      }

      async function demo(): Promise<MatchSummary> {
        const [match] = (await call('GET', '/api/matches')).body as MatchSummary[];
        if (match === undefined) throw new Error('no match');
        return match;
      }

      it('after innings 1: innings_break, resumesAt = its last ball + INNINGS_BREAK_MS, the target set', async () => {
        await bowl(Array<Outcome>(29).fill(dot).concat(four)); // 5 overs: 4 runs

        expect(await demo()).toMatchObject({
          status: 'innings_break',
          resumesAt: new Date((await lastBallAt()) + 10_000).toISOString(),
          innings: 2,
          battingTeam: 'Australia',
          score: { runs: 0, wickets: 0, overs: '0.0', runRate: null },
          target: 5,
        });
      });

      it("after a cycle's result: upcoming, resumesAt = the result + PRE_MATCH_MS, the new cycle at 0/0", async () => {
        await bowl(Array<Outcome>(60).fill(dot)); // both innings: 0 runs, so innings 2 falls short

        expect(await demo()).toMatchObject({
          status: 'upcoming',
          resumesAt: new Date((await lastBallAt()) + 20_000).toISOString(),
          cycle: 2,
          innings: 1,
          score: { runs: 0, wickets: 0, overs: '0.0', runRate: null },
          target: null,
        });
      });

      it('once the break is over (or play has begun): live, resumesAt null', async () => {
        await bowl(Array<Outcome>(30).fill(dot));
        await pool.query("UPDATE balls SET created_at = created_at - interval '11 seconds'");

        expect(await demo()).toMatchObject({ status: 'live', resumesAt: null, innings: 2 });

        await bowl([dot]);
        expect(await demo()).toMatchObject({ status: 'live', resumesAt: null });
      });

      it('a stopped match shows stopped, even during a break; start brings the break back', async () => {
        await bowl(Array<Outcome>(30).fill(dot));

        const stopped = await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'stop' },
        });
        const started = await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'start' },
        });

        expect((stopped.body as { match: MatchSummary }).match).toMatchObject({
          status: 'stopped',
          resumesAt: null,
        });
        expect((started.body as { match: MatchSummary }).match).toMatchObject({
          status: 'innings_break',
          resumesAt: new Date((await lastBallAt()) + 10_000).toISOString(),
        });
      });

      it('/simulate reset during a break: a new cycle, live at once (no break)', async () => {
        await bowl(Array<Outcome>(60).fill(dot));

        const reset = await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'reset' },
        });

        expect((reset.body as { match: MatchSummary }).match).toMatchObject({
          status: 'live',
          resumesAt: null,
          cycle: 3,
        });
      });

      it('shows the live score after some balls: wides add runs but not balls', async () => {
        await bowl([four, wide, dot, wicket, four]);

        const result = await call('GET', '/api/matches');
        const [match] = result.body as MatchSummary[];

        expect(match).toMatchObject({
          lastSeq: 5,
          score: { runs: 9, wickets: 1, overs: '0.4', runRate: 13.5 },
        });
      });
    });

    describe('GET /api/matches/:id/balls?since=', () => {
      it('without since, answers every ball in seq order as { balls: [...] }', async () => {
        await bowl([four, wide, dot]);

        const result = await call('GET', '/api/matches/demo/balls');
        const body = result.body as { balls: Ball[] };

        expect(result.status).toBe(200);
        expect(Object.keys(body)).toEqual(['balls']);
        expect(body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
        expect(body.balls[1]).toMatchObject({
          seq: 2,
          legal: false,
          extraType: 'wide',
          ballInOver: 1,
          score: { runs: 5, wickets: 0, overs: '0.1', runRate: 30 },
          commentary: 'A. Thornbury to K. Dhanraj, wide.',
          commentarySource: 'template',
        });
      });

      it('answers only the balls after since, with no paging limit', async () => {
        await bowl(Array<Outcome>(70).fill(dot)); // more than one page of the old design

        const all = (await call('GET', '/api/matches/demo/balls?since=0')).body as {
          balls: Ball[];
        };
        const after = (await call('GET', '/api/matches/demo/balls?since=65')).body as {
          balls: Ball[];
        };

        expect(all.balls).toHaveLength(70);
        expect(after.balls.map((b) => b.seq)).toEqual([66, 67, 68, 69, 70]);
      });

      it('answers an empty list when since is the latest seq or beyond', async () => {
        await bowl([dot]);

        expect((await call('GET', '/api/matches/demo/balls?since=1')).body).toEqual({ balls: [] });
        expect((await call('GET', '/api/matches/demo/balls?since=999')).body).toEqual({
          balls: [],
        });
      });

      it('answers 404 NOT_FOUND for an unknown match', async () => {
        const result = await call('GET', '/api/matches/nope/balls');

        expect(result).toEqual({
          status: 404,
          body: { error: { code: 'NOT_FOUND', message: 'Match not found' } },
        });
      });
    });

    describe('POST /api/matches/:id/simulate (admin)', () => {
      it('with no body, starts the match and answers { match } as in GET /api/matches', async () => {
        await pool.query("UPDATE matches SET status = 'stopped'");

        const result = await call('POST', '/api/matches/demo/simulate', { token: admin });
        const list = await call('GET', '/api/matches');

        expect(result.status).toBe(200);
        expect(result.body).toEqual({ match: (list.body as MatchSummary[])[0] });
        expect((result.body as { match: MatchSummary }).match.status).toBe('live');
      });

      it('stop: status stopped, and the simulator bowls nothing until start', async () => {
        const stopped = await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'stop' },
        });
        await bowl([dot]);

        expect((stopped.body as { match: MatchSummary }).match.status).toBe('stopped');
        expect((await call('GET', '/api/matches/demo/balls')).body).toEqual({ balls: [] });

        await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'start' },
        });
        await bowl([dot]);
        expect(
          ((await call('GET', '/api/matches/demo/balls')).body as { balls: Ball[] }).balls,
        ).toHaveLength(1);
      });

      it('reset: a new cycle from innings 1, over 1; seq keeps counting', async () => {
        await bowl([four, four, dot]);

        const result = await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'reset' },
        });
        await bowl([dot]);
        const balls = (
          (await call('GET', '/api/matches/demo/balls?since=3')).body as { balls: Ball[] }
        ).balls;

        expect((result.body as { match: MatchSummary }).match).toMatchObject({
          status: 'live',
          cycle: 2,
          innings: 1,
          score: { runs: 0, wickets: 0, overs: '0.0', runRate: null },
          lastSeq: 3,
        });
        expect(balls).toEqual([
          expect.objectContaining({ seq: 4, cycle: 2, innings: 1, over: 1, ballInOver: 1 }),
        ]);
      });

      // Retention keeps 3 hours of balls (26 Dec; 24 hours before, and two cycles before that).
      it('reset also applies retention: balls bowled more than 3 hours ago are deleted', async () => {
        await bowl([dot]); // cycle 1
        await pool.query(
          "UPDATE balls SET created_at = created_at - interval '4 hours' WHERE cycle = 1",
        );
        await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'reset' },
        });
        await bowl([dot]); // cycle 2

        const { rows } = await pool.query<{ cycle: number }>(
          'SELECT DISTINCT cycle FROM balls ORDER BY cycle',
        );
        expect(rows).toEqual([{ cycle: 2 }]);
      });

      it('reset keeps the balls of the last 3 hours, whatever their cycle', async () => {
        await bowl([dot]); // cycle 1
        // Bowled 2 hours ago: still kept.
        await pool.query(
          "UPDATE balls SET created_at = created_at - interval '2 hours' WHERE cycle = 1",
        );
        await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'reset' },
        });
        await bowl([dot]); // cycle 2
        await call('POST', '/api/matches/demo/simulate', {
          token: admin,
          body: { action: 'reset' },
        });

        const { rows } = await pool.query<{ cycle: number }>(
          'SELECT DISTINCT cycle FROM balls ORDER BY cycle',
        );
        expect(rows).toEqual([{ cycle: 1 }, { cycle: 2 }]);
      });

      it('answers 404 NOT_FOUND for an unknown match', async () => {
        const result = await call('POST', '/api/matches/nope/simulate', { token: admin });

        expect(result).toEqual({
          status: 404,
          body: { error: { code: 'NOT_FOUND', message: 'Match not found' } },
        });
      });
    });

    describe('the server bowls on its own (SIM_ENABLED)', () => {
      async function ballCount(): Promise<number> {
        const { rows } = await pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM balls WHERE match_id = 'demo'",
        );
        return Number(rows[0]?.n);
      }

      it('balls appear for match demo with no client connected; close() stops the loop', async () => {
        const own = await startServer({
          ...config,
          simulator: { ...config.simulator, enabled: true, intervalMs: 20 },
        });
        try {
          expect(own.simulator).not.toBeNull();
          const deadline = Date.now() + 3000;
          while ((await ballCount()) < 3 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        } finally {
          await own.close();
        }
        const afterClose = await ballCount();
        await new Promise((resolve) => setTimeout(resolve, 100));

        expect(afterClose).toBeGreaterThanOrEqual(3);
        expect(await ballCount()).toBe(afterClose);
      });
    });
  },
);
