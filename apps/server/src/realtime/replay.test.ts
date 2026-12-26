// The reconnect replay with a real hub, fake sockets and a fake pool: no database. The fake
// pool can broadcast a live ball while a query is "in flight", which is the race the
// buffer exists for.
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { toBall, type BallRow } from '../matches/views.js';
import { createFanConnection, createHub, type FanSocket, type Hub } from './hub.js';
import { createReplay } from './replay.js';

const OPEN = 1;
const CLOSED = 3;

class FakeSocket implements FanSocket {
  readyState = OPEN;
  bufferedAmount = 0;
  sent: string[] = [];
  send(data: string): void {
    // Viewer counts (sent on every join) are not part of the replay.
    if (data.includes('"type":"viewers"')) {
      return;
    }
    this.sent.push(data);
  }
  ping(): void {}
  terminate(): void {
    this.readyState = CLOSED;
  }
  frames() {
    return this.sent.map((data) => {
      const frame = JSON.parse(data) as
        { type: 'ball'; seq: number } | { type: 'replay_done'; count: number };
      return frame.type === 'ball' ? frame.seq : frame;
    });
  }
}

function row(seq: number): BallRow {
  return {
    match_id: 'demo',
    seq: String(seq),
    cycle: 1,
    innings: 1,
    over_no: 1,
    ball_in_over: 1,
    legal: true,
    runs: 1,
    extras: 0,
    extra_type: null,
    wicket: false,
    batter: 'A',
    bowler: 'B',
    score_runs: seq,
    score_wkts: 0,
    commentary: null,
    commentary_source: 'template',
    created_at: new Date('2026-12-24T00:00:00Z'),
  };
}

// stored: balls in the database. duringQuery: runs inside the first query, before it answers.
// latest: the match's last_seq, when retention has deleted balls up to it (default: the last
// stored ball).
function fakePool(stored: number[], duringQuery?: () => void, latest?: number) {
  let lastSeq = latest ?? (stored.length === 0 ? 0 : Math.max(...stored));
  let first = true;
  const pool = {
    query(sql: string, params: unknown[]) {
      if (first) {
        first = false;
        duringQuery?.();
      }
      if (sql.includes('FROM matches')) {
        return Promise.resolve({ rows: [{ last_seq: String(lastSeq) }] });
      }
      const [, after, upTo] = params as [string, number, number];
      const rows = stored.filter((s) => s > after && s <= upTo).sort((a, b) => a - b);
      return Promise.resolve({ rows: rows.map(row) });
    },
  };
  return {
    pool: pool as unknown as Pool,
    commit(seq: number) {
      stored.push(seq);
      lastSeq = seq;
    },
  };
}

function setup(
  stored: number[],
  since: number | null,
  duringQuery?: (hub: Hub) => void,
  latest?: number,
) {
  const hub = createHub();
  const socket = new FakeSocket();
  const connection = createFanConnection(socket, 'demo', since);
  const db = fakePool(stored, () => duringQuery?.(hub), latest);
  hub.join(connection);
  const replay = createReplay(db.pool, hub);
  return { hub, socket, connection, db, run: () => replay(connection, 'demo', since) };
}

// A live ball as the simulator produces it: commit, then broadcast.
function live(hub: Hub, db: { commit(seq: number): void }, seq: number): void {
  db.commit(seq);
  hub.broadcastBall(toBall(row(seq)));
}

describe('replay', () => {
  it('sends the missed balls in order, then goes live', async () => {
    const t = setup([41, 42, 43, 44, 45], 42);
    await t.run();
    const done = { type: 'replay_done', count: 3 };
    expect(t.socket.frames()).toEqual([43, 44, 45, done]);
    expect(t.connection.lastSentSeq).toBe(45);
    expect(t.connection.replaying).toBe(false);

    live(t.hub, t.db, 46);
    expect(t.socket.frames()).toEqual([43, 44, 45, done, 46]);
  });

  it('a ball committed during the replay arrives once, after the backlog', async () => {
    const holder: { db?: ReturnType<typeof fakePool> } = {};
    const t = setup([42, 43, 44, 45], 42, (hub) => {
      // 46 commits and is broadcast before the high-water read answers: it is in both
      // the database read and the buffer.
      if (holder.db) live(hub, holder.db, 46);
    });
    holder.db = t.db;
    await t.run();
    expect(t.socket.frames()).toEqual([43, 44, 45, 46, { type: 'replay_done', count: 4 }]);
  });

  it('counts a buffered ball after the high-water mark and marks only this fan', async () => {
    const t = setup([1], 0, (hub) => hub.broadcastBall(toBall(row(2))));
    const other = new FakeSocket();
    t.hub.join(createFanConnection(other, 'demo', null));
    await t.run();
    expect(t.socket.frames()).toEqual([1, 2, { type: 'replay_done', count: 2 }]);
    expect(other.frames()).toEqual([2]);
  });

  it('does not mark a failed replay as complete', async () => {
    const t = setup([1], 0, () => {
      throw new Error('query failed');
    });
    await expect(t.run()).rejects.toThrow('query failed');
    expect(t.socket.sent).toEqual([]);
  });

  it('does not mark a replay as complete when the fan leaves partway', async () => {
    const t = setup([1, 2, 3], 0);
    // The socket closes right after the first replayed ball goes out.
    const send = t.socket.send.bind(t.socket);
    t.socket.send = (data: string) => {
      send(data);
      t.socket.terminate();
    };
    await t.run();
    expect(t.socket.frames()).toEqual([1]);
    expect(t.connection.replaying).toBe(false);
  });

  it("marks each reconnect once, with that replay's own count", async () => {
    const t = setup([1, 2, 3], 1);
    await t.run();
    live(t.hub, t.db, 4);
    t.hub.leave(t.connection);
    // Ball 5 is committed while the fan is away; it comes back with the cursor of ball 4.
    t.db.commit(5);
    const again = new FakeSocket();
    const next = createFanConnection(again, 'demo', 4);
    t.hub.join(next);
    await createReplay(t.db.pool, t.hub)(next, 'demo', 4);
    expect(t.socket.frames()).toEqual([2, 3, { type: 'replay_done', count: 2 }, 4]);
    expect(again.frames()).toEqual([5, { type: 'replay_done', count: 1 }]);
  });

  it('since = null: live only, no queries sent to the fan', async () => {
    const t = setup([1, 2, 3], null);
    await t.run();
    expect(t.socket.sent).toEqual([]);
    live(t.hub, t.db, 4);
    expect(t.socket.frames()).toEqual([4]);
  });

  it.each([3, 99])(
    'reports zero when since=%i is at or ahead of the latest ball',
    async (since) => {
      const t = setup([1, 2, 3], since);
      await t.run();
      expect(t.socket.frames()).toEqual([{ type: 'replay_done', count: 0 }]);
      expect(t.connection.replaying).toBe(false);
    },
  );

  // 26 Dec: the page's banner said "Caught up on 1 delivery" after a reconnect that missed
  // nothing. In each test below, the broadcast of a ball the fan already has (seq <= since)
  // lands in the buffer during the replay. The page drops such a copy but shows the count.
  it('since = the latest ball: nothing missed, so nothing sent and a count of 0', async () => {
    const t = setup([1, 2, 3], 3, (hub) => hub.broadcastBall(toBall(row(3))));
    await t.run();
    expect(t.socket.frames()).toEqual([{ type: 'replay_done', count: 0 }]);
    expect(t.connection.lastSentSeq).toBe(0);
  });

  it('since = the latest ball minus 3: the 3 missed balls, then a count of 3', async () => {
    const t = setup([1, 2, 3, 4, 5, 6], 3, (hub) => hub.broadcastBall(toBall(row(3))));
    await t.run();
    expect(t.socket.frames()).toEqual([4, 5, 6, { type: 'replay_done', count: 3 }]);
  });

  // A since above the database's latest ball comes from before a database reset: the buffered
  // balls are new to the fan whatever their seq, so they still go out (the decision above).
  it('since ahead of the database: buffered balls still go out, and count', async () => {
    const t = setup([1], 99, (hub) => hub.broadcastBall(toBall(row(2))));
    await t.run();
    expect(t.socket.frames()).toEqual([2, { type: 'replay_done', count: 1 }]);
  });

  it('since older than the retained history starts at the oldest ball kept, and says there is a gap', async () => {
    const t = setup([100, 101, 102], 5);
    await t.run();
    expect(t.socket.frames()).toEqual([
      100,
      101,
      102,
      { type: 'replay_done', count: 3, gap: true },
    ]);
  });

  it('every ball after since is gone (retention deleted them): nothing to send, and a gap', async () => {
    // The match is at seq 50, but retention has deleted every ball up to it.
    const t = setup([], 5, undefined, 50);
    await t.run();
    expect(t.socket.frames()).toEqual([{ type: 'replay_done', count: 0, gap: true }]);
  });

  it('a live ball after a deleted backlog is sent, and the gap still reported', async () => {
    const t = setup([], 5, (hub) => hub.broadcastBall(toBall(row(51))), 50);
    await t.run();
    expect(t.socket.frames()).toEqual([51, { type: 'replay_done', count: 1, gap: true }]);
  });

  it('no gap when the replay starts right after since, even across pages of 500', async () => {
    const stored = Array.from({ length: 1200 }, (_, i) => i + 1);
    const t = setup(stored, 0);
    await t.run();
    expect(t.socket.frames().at(-1)).toEqual({ type: 'replay_done', count: 1200 });
  });

  it('a replay larger than the send buffer waits for it to drain, so the fan is not dropped', async () => {
    // 450 balls of 1000 bytes each: 450 KB, more than MAX_BUFFERED_BYTES (256 KiB). The
    // network takes everything waiting every 5 ms.
    const stored = Array.from({ length: 450 }, (_, i) => i + 1);
    const t = setup(stored, 0);
    const send = t.socket.send.bind(t.socket);
    t.socket.send = (data: string) => {
      send(data);
      t.socket.bufferedAmount += 1000;
    };
    const network = setInterval(() => {
      t.socket.bufferedAmount = 0;
    }, 5);
    try {
      await t.run();
    } finally {
      clearInterval(network);
    }
    expect(t.socket.readyState).toBe(OPEN);
    const frames = t.socket.frames();
    expect(frames).toHaveLength(451);
    expect(frames.at(-1)).toEqual({ type: 'replay_done', count: 450 });
  });

  it('a fan whose buffer never drains is dropped after the wait, and the replay ends', async () => {
    const stored = Array.from({ length: 450 }, (_, i) => i + 1);
    const hub = createHub();
    const socket = new FakeSocket();
    const connection = createFanConnection(socket, 'demo', 0);
    hub.join(connection);
    const replay = createReplay(fakePool(stored).pool, hub, { drainWaitMs: 50 });
    // Nothing ever leaves: every frame stays waiting.
    const send = socket.send.bind(socket);
    socket.send = (data: string) => {
      send(data);
      socket.bufferedAmount += 1000;
    };
    await replay(connection, 'demo', 0);
    expect(socket.readyState).toBe(CLOSED);
    expect(socket.frames().length).toBeLessThan(450);
    expect(socket.sent.some((data) => data.includes('replay_done'))).toBe(false);
  });

  it('a fan whose replay buffer fills up is dropped', () => {
    const hub = createHub({ maxReplayBuffer: 2 });
    const socket = new FakeSocket();
    const connection = createFanConnection(socket, 'demo', 0);
    hub.join(connection);
    connection.replaying = true;
    hub.broadcastBall(toBall(row(1)));
    hub.broadcastBall(toBall(row(2)));
    hub.broadcastBall(toBall(row(3)));
    expect(socket.readyState).toBe(CLOSED);
    expect(hub.fanCount('demo')).toBe(0);
  });

  it('a fan dropped mid-replay stops the replay and clears its buffer', async () => {
    const t = setup([1, 2, 3], 0);
    t.socket.terminate();
    await t.run();
    expect(t.socket.sent).toEqual([]);
    expect(t.connection.buffer).toEqual([]);
    expect(t.connection.replaying).toBe(false);
  });
});
