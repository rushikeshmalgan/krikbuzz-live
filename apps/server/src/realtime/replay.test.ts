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
function fakePool(stored: number[], duringQuery?: () => void) {
  let lastSeq = stored.length === 0 ? 0 : Math.max(...stored);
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

function setup(stored: number[], since: number | null, duringQuery?: (hub: Hub) => void) {
  const hub = createHub();
  const socket = new FakeSocket();
  const connection = createFanConnection(socket, 'demo', since);
  const db = fakePool(stored, () => duringQuery?.(hub));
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

  it('since older than the retained history starts at the oldest ball kept', async () => {
    const t = setup([100, 101, 102], 5);
    await t.run();
    expect(t.socket.frames()).toEqual([100, 101, 102, { type: 'replay_done', count: 3 }]);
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
