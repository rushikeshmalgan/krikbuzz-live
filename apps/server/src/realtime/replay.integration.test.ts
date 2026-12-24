// The reconnect replay (createReplay in replay.ts, T-007) on the local test database in
// TEST_DATABASE_URL: the real hub, a fake fan socket that records the balls it is sent, and
// real ball rows. replay.test.ts runs the same replay against a fake pool; these cases run its
// queries against Postgres. They follow API_SPEC "Replay on connect":
//   - no since, or a since at or past the latest ball, means live only;
//   - a since older than the retained history starts at the oldest ball kept;
//   - a fan with more than 1000 live balls waiting during the replay is dropped.
//
// The cases' live balls arrive "during the query": poolWithHook runs them just before the
// replay's first query that names the balls table reaches the database, through pool.query
// or a client from pool.connect(). The helper checks at the end make sure that a failing case
// points at the replay, not at a helper.
// Without TEST_DATABASE_URL these tests are reported as skipped.
import type { Pool, QueryConfig, QueryResult, QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { BALL_COLUMNS, toBall, type Ball, type BallRow } from '../matches/views.js';
import { assertSafeTestDatabaseUrl, resetTestDatabase } from '../testing/test-database.js';
import {
  createFanConnection,
  createHub,
  type FanConnection,
  type FanSocket,
  type Hub,
} from './hub.js';
import { createReplay } from './replay.js';

const testUrl = process.env.TEST_DATABASE_URL;
const hasTestDatabase = testUrl !== undefined && testUrl !== '';
const MATCH = 'demo';

// API_SPEC: more live balls than this waiting while the backlog is sent, and the fan is
// dropped. It reconnects with since and starts again.
const MAX_BUFFERED_BALLS = 1000;

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

// The replay as the server builds it (connection.ts: createReplay(pool, hub)), with each
// case's pool and hub.
function replay(
  connection: FanConnection,
  matchId: string,
  since: number | null,
  replayPool: Pool,
  replayHub: Hub,
): Promise<void> {
  return createReplay(replayPool, replayHub)(connection, matchId, since);
}

interface BallFrame extends Ball {
  type: 'ball';
  sentAt: string;
}

// One fan's socket, as the hub sees it. It records each ball frame sent while it is open.
class FakeFanSocket implements FanSocket {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly balls: BallFrame[] = [];
  // Frames sent after it closed. A real socket drops them without a word; none should come.
  sentAfterClose = 0;
  // Dropped by the hub: terminate() ends the connection at once.
  terminated = false;

  get seqs(): number[] {
    return this.balls.map((ball) => ball.seq);
  }

  send(data: string): void {
    if (this.readyState !== WebSocket.OPEN) {
      this.sentAfterClose += 1;
      return;
    }
    const frame = JSON.parse(data) as { type?: unknown };
    if (frame.type === 'ball') {
      this.balls.push(frame as BallFrame);
    }
  }

  ping(): void {
    // The heartbeat is not started in these tests.
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = WebSocket.CLOSED;
  }

  // The fan closes its tab: the socket as its close event finds it.
  disconnect(): void {
    this.readyState = WebSocket.CLOSED;
  }
}

let pool: Pool;
let hub: Hub;

// The local test database, emptied before each test: the demo match, with no balls yet.
function useTestDatabase(): void {
  beforeAll(async () => {
    assertSafeTestDatabaseUrl(testUrl ?? '', process.env.DATABASE_URL);
    pool = createPool(testUrl ?? '');
    await resetTestDatabase(pool);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE balls, scored_overs, predictions, chat_messages, matches CASCADE');
    await pool.query(
      `INSERT INTO matches (id, team_a, team_b, status, cycle, last_seq, overs_per_innings, state)
       VALUES ($1, 'India', 'Australia', 'live', 1, 0, 5, '{}')`,
      [MATCH],
    );
    hub = createHub();
  });
}

// Stores balls from..to of the demo match, as the simulator would have: one legal dot ball
// each, six to an over. Moves matches.last_seq on to the last of them, which is the replay's
// high-water mark. Returns them as the hub broadcasts them, in seq order.
async function insertBalls(from: number, to: number, cycle = 1): Promise<Ball[]> {
  const { rows } = await pool.query<BallRow>(
    `INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_in_over, legal, runs,
                        extras, extra_type, wicket, batter, bowler, score_runs, score_wkts,
                        commentary, commentary_source)
     SELECT $1::text, s, $4::int, 1, (s - 1) / 6 + 1, (s - 1) % 6 + 1, true, 0, 0, NULL, false,
            'K. Dhanraj', 'A. Thornbury', 0, 0, 'A. Thornbury to K. Dhanraj, no run.', 'template'
     FROM generate_series($2::bigint, $3::bigint) AS s
     RETURNING ${BALL_COLUMNS}`,
    [MATCH, from, to, cycle],
  );
  await pool.query(
    `UPDATE matches SET last_seq = GREATEST(last_seq, $2), cycle = GREATEST(cycle, $3)
     WHERE id = $1`,
    [MATCH, to, cycle],
  );
  return rows.map(toBall).sort((a, b) => a.seq - b.seq);
}

async function insertBall(seq: number, cycle = 1): Promise<Ball> {
  const [ball] = await insertBalls(seq, seq, cycle);
  if (ball === undefined) {
    throw new Error(`ball ${seq} was not stored`);
  }
  return ball;
}

type Query = string | QueryConfig;

// The pool the replay is given: the test pool, plus a hook that runs once, just before the
// replay's first query that names the balls table reaches the database. The cases' live balls
// arrive in the hook, so they arrive during the replay's query. It works for pool.query and
// for a client from pool.connect().
function poolWithHook(hook: () => Promise<void>): { pool: Pool; hookRan: () => boolean } {
  let ran = false;
  async function before(query: Query): Promise<void> {
    const text = typeof query === 'string' ? query : query.text;
    if (!ran && /\bballs\b/i.test(text)) {
      ran = true;
      await hook();
    }
  }
  const hooked = {
    async query(query: Query, values?: unknown[]): Promise<QueryResult<QueryResultRow>> {
      await before(query);
      return pool.query(query, values);
    },
    async connect() {
      const client = await pool.connect();
      return {
        async query(query: Query, values?: unknown[]): Promise<QueryResult<QueryResultRow>> {
          await before(query);
          return client.query(query, values);
        },
        release(error?: Error | boolean): void {
          client.release(error);
        },
      };
    },
  };
  return { pool: hooked as unknown as Pool, hookRan: () => ran };
}

// A fan joins the match's room, as connection.ts does just before it calls the replay.
function join(since: number | null): { socket: FakeFanSocket; connection: FanConnection } {
  const socket = new FakeFanSocket();
  const connection = createFanConnection(socket, MATCH, since);
  hub.join(connection);
  return { socket, connection };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

describe('the reconnect replay (T-007)', () => {
  describe.skipIf(!hasTestDatabase)('on the test database (TEST_DATABASE_URL)', () => {
    useTestDatabase();

    describe('empty backlog', () => {
      it('since is the latest ball: nothing is replayed, and the next live ball goes out', async () => {
        await insertBalls(1, 45);
        const { socket, connection } = join(45);

        await replay(connection, MATCH, 45, pool, hub);
        hub.broadcastBall(await insertBall(46));

        expect(socket.seqs).toEqual([46]);
      });

      it('a match with no balls yet (since 0): the first live ball goes out', async () => {
        const { socket, connection } = join(0);

        await replay(connection, MATCH, 0, pool, hub);
        hub.broadcastBall(await insertBall(1));

        expect(socket.seqs).toEqual([1]);
      });
    });

    it('normal gap: since 42, balls 43 to 45 stored, 45 and 46 arriving live during the query: 43, 44, 45, 46, each once, in order', async () => {
      const stored = await insertBalls(1, 44);
      const ball45 = await insertBall(45);
      const { socket, connection } = join(42);
      const { pool: replayPool, hookRan } = poolWithHook(async () => {
        // Ball 45 was stored before the replay read the database, but its broadcast comes only
        // now. Ball 46 is stored and broadcast while the replay's query runs.
        const ball46 = await insertBall(46);
        hub.broadcastBall(ball45);
        hub.broadcastBall(ball46);
      });

      await replay(connection, MATCH, 42, replayPool, hub);

      expect(hookRan()).toBe(true);
      expect(socket.seqs).toEqual([43, 44, 45, 46]);
      expect(socket.sentAfterClose).toBe(0);
      // A replayed ball is the contract's ball message: the REST ball, "type" and "sentAt".
      expect(socket.balls[0]).toEqual({
        type: 'ball',
        ...stored.find((ball) => ball.seq === 43),
        sentAt: expect.stringMatching(ISO_TIME) as unknown,
      });

      // Then live: the next ball goes straight out.
      hub.broadcastBall(await insertBall(47));
      expect(socket.seqs).toEqual([43, 44, 45, 46, 47]);
    });

    it('since ahead of the latest ball (a client that saw the database before a reset): live only', async () => {
      await insertBalls(1, 45);
      const { socket, connection } = join(100);

      await replay(connection, MATCH, 100, pool, hub);
      hub.broadcastBall(await insertBall(46));

      expect(socket.seqs).toEqual([46]);
    });

    it('no since (a first visit): live only, nothing from the database', async () => {
      await insertBalls(1, 45);
      const { socket, connection } = join(null);

      await replay(connection, MATCH, null, pool, hub);
      hub.broadcastBall(await insertBall(46));

      expect(socket.seqs).toEqual([46]);
    });

    it('since older than the oldest retained ball: the replay starts at the oldest retained ball', async () => {
      // Retention has removed cycle 1; cycles 2 and 3 are kept: seq 101 to 130.
      await insertBalls(101, 115, 2);
      await insertBalls(116, 130, 3);
      const { socket, connection } = join(42);

      await replay(connection, MATCH, 42, pool, hub);
      expect(socket.seqs).toEqual(range(101, 130));

      hub.broadcastBall(await insertBall(131, 3));
      expect(socket.seqs).toEqual(range(101, 131));
    });

    describe(`a buffer of more than ${MAX_BUFFERED_BALLS} live balls`, () => {
      it(`flushes a buffer of exactly ${MAX_BUFFERED_BALLS} in full`, async () => {
        await insertBalls(1, 45);
        const { socket, connection } = join(42);
        const { pool: replayPool, hookRan } = poolWithHook(async () => {
          for (const ball of await insertBalls(46, 45 + MAX_BUFFERED_BALLS)) {
            hub.broadcastBall(ball);
          }
        });

        await replay(connection, MATCH, 42, replayPool, hub);

        expect(hookRan()).toBe(true);
        expect(socket.terminated).toBe(false);
        expect(socket.seqs).toEqual(range(43, 45 + MAX_BUFFERED_BALLS));
      });

      it(`drops the fan at ${MAX_BUFFERED_BALLS + 1}`, async () => {
        await insertBalls(1, 45);
        const { socket, connection } = join(42);
        const { pool: replayPool, hookRan } = poolWithHook(async () => {
          for (const ball of await insertBalls(46, 46 + MAX_BUFFERED_BALLS)) {
            hub.broadcastBall(ball);
          }
        });

        // The hub drops the fan (terminate: the client sees 1006 and reconnects with since).
        // The replay then finds the socket closed and ends without an error.
        await expect(replay(connection, MATCH, 42, replayPool, hub)).resolves.toBeUndefined();

        expect(hookRan()).toBe(true);
        expect(socket.terminated).toBe(true);
        // Whatever it was sent before that has no gap and no repeat.
        expect(socket.seqs).toEqual(range(43, 42 + socket.seqs.length));
        expect(socket.sentAfterClose).toBe(0);
      });
    });

    it('sends nothing more to a fan that disconnects during the replay, and ends without an error', async () => {
      await insertBalls(1, 45);
      const { socket, connection } = join(42);
      const { pool: replayPool, hookRan } = poolWithHook(async () => {
        // The fan closes its tab while the backlog query runs. Its close event takes it out of
        // the room (connection.ts); the next ball goes to the other fans.
        socket.disconnect();
        hub.leave(connection);
        hub.broadcastBall(await insertBall(46));
      });

      // A disconnect is not a server error: connection.ts would log one if the replay threw.
      await expect(replay(connection, MATCH, 42, replayPool, hub)).resolves.toBeUndefined();

      expect(hookRan()).toBe(true);
      expect(socket.seqs).toEqual([]);
      expect(socket.sentAfterClose).toBe(0);
    });
  });
});

describe.skipIf(!hasTestDatabase)('replay test helpers (TEST_DATABASE_URL)', () => {
  useTestDatabase();

  it('insertBalls stores the balls in seq order, six to an over, and moves last_seq on', async () => {
    const balls = await insertBalls(1, 7);

    expect(balls.map((ball) => ball.seq)).toEqual(range(1, 7));
    expect(balls[6]).toMatchObject({ over: 2, ballInOver: 1, legal: true, cycle: 1 });
    const { rows } = await pool.query<{ last_seq: string }>(
      'SELECT last_seq FROM matches WHERE id = $1',
      [MATCH],
    );
    expect(rows).toEqual([{ last_seq: '7' }]);
  });

  it('poolWithHook runs its hook once, just before the first query that names balls reaches the database', async () => {
    await insertBalls(1, 3);
    const order: string[] = [];
    const { pool: hooked, hookRan } = poolWithHook(async () => {
      order.push('hook');
      await insertBall(4);
    });

    await hooked.query('SELECT last_seq FROM matches WHERE id = $1', [MATCH]);
    expect(hookRan()).toBe(false);
    const { rows } = await hooked.query<{ seq: string }>(
      'SELECT seq FROM balls WHERE match_id = $1 ORDER BY seq',
      [MATCH],
    );
    order.push(`read ${rows.length}`);
    await hooked.query('SELECT count(*) FROM balls');

    // The ball stored in the hook is in that query's result: the hook ran before it.
    expect(order).toEqual(['hook', 'read 4']);
    expect(hookRan()).toBe(true);
  });

  it('poolWithHook runs the hook for a client from pool.connect() too', async () => {
    const { pool: hooked, hookRan } = poolWithHook(() => Promise.resolve());

    const client = await hooked.connect();
    try {
      await client.query('SELECT 1 FROM balls');
    } finally {
      client.release();
    }

    expect(hookRan()).toBe(true);
  });

  it('the fake socket records the ball frames sent while it is open, in order, and counts any sent after it closed', async () => {
    const { socket, connection } = join(null);
    hub.broadcastBall(await insertBall(1));
    hub.broadcast(MATCH, { type: 'leaderboard', leaderboard: [] });
    hub.broadcastBall(await insertBall(2));
    expect(socket.seqs).toEqual([1, 2]);

    socket.disconnect();
    // The hub checks readyState first; a send that goes around the hub still reaches the socket.
    expect(hub.send(connection, 3, JSON.stringify({ type: 'ball', seq: 3 }))).toBe(false);
    socket.send(JSON.stringify({ type: 'ball', seq: 3 }));

    expect(socket.seqs).toEqual([1, 2]);
    expect(socket.sentAfterClose).toBe(1);
  });
});
