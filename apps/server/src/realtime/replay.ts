// The reconnect replay (T-007). connection.ts calls it once per fan, in the same synchronous
// step as hub.join. It sends the balls the fan missed (seq > since), then switches the fan to
// live. Live balls that arrive meanwhile wait in connection.buffer (hub.broadcastBall), so
// there is no gap between "read the history" and "listen for new balls"; the overlap is
// removed by seq.
//
// Decisions:
// - since = null: a first visit. Live only, no replay.
// - since >= the latest ball (including a since from before a database reset): nothing to
//   replay; the fan goes live with whatever was buffered after since (all of it after a
//   reset).
// - since older than the retained history (3 hours since 26 Dec): the query simply starts at
//   the oldest ball kept, and replay_done says gap: true, so the client reloads its snapshot.
//   Seqs are never reused and the balls kept have no holes, so a gap shows as a first ball
//   after since + 1, or as no ball at all up to the high-water mark.
// - A long replay (since=0 is at most about 4,320 balls, 1.6 MB, with 3 hours kept) pauses whenever
//   the fan's send buffer is full, so the hub's slow-fan limit (MAX_BUFFERED_BYTES) never
//   drops a fan that is reading; one that takes nothing for drainWaitMs is dropped.
// - Errors throw: connection.ts closes the socket with 1011 and the client reconnects.
import type { Pool } from 'pg';
import { WebSocket } from 'ws';
import { BALL_COLUMNS, toBall, type BallRow } from '../matches/views.js';
import type { ReplayFn } from './connection.js';
import { ballFrame, type FanSocket, type Hub } from './hub.js';

// Balls per query, so a long history is read in pieces rather than one huge read.
export const REPLAY_PAGE_SIZE = 500;
// The backlog pauses while more than this waits on the fan's socket (about 160 balls), well
// under the hub's 256 KiB limit...
export const REPLAY_PAUSE_BYTES = 64 * 1024;
// ...for at most this long at a time.
export const REPLAY_DRAIN_WAIT_MS = 10_000;
const DRAIN_POLL_MS = 10;

export interface ReplayOptions {
  drainWaitMs?: number;
}

// true once at most REPLAY_PAUSE_BYTES wait; false if the socket closed or the wait ran out.
async function drained(socket: FanSocket, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (socket.bufferedAmount > REPLAY_PAUSE_BYTES) {
    if (socket.readyState !== WebSocket.OPEN || Date.now() >= deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
  }
  return true;
}

export function createReplay(
  pool: Pool,
  hub: Hub,
  { drainWaitMs = REPLAY_DRAIN_WAIT_MS }: ReplayOptions = {},
): ReplayFn {
  return async function replayMissed(connection, matchId, since) {
    if (since === null) {
      return;
    }
    // 1. Buffer first, before any await: from here on every live ball for this fan goes to
    //    connection.buffer instead of the socket.
    connection.replaying = true;
    let count = 0;
    // The seq this fan needs next; a ball after it means retention deleted some (a gap).
    let next = since + 1;
    let gap = false;
    try {
      // 2. High-water mark: every ball up to last_seq is committed. Any later ball commits
      //    after this read, so after the flag went up, so it is in the buffer.
      const { rows: matchRows } = await pool.query<{ last_seq: string }>(
        'SELECT last_seq FROM matches WHERE id = $1',
        [matchId],
      );
      const latest = matchRows[0];
      const highWater = latest === undefined ? 0 : Number(latest.last_seq);

      // 3. Backlog: since < seq <= highWater, in pages, in seq order.
      let cursor = since;
      while (cursor < highWater) {
        const { rows } = await pool.query<BallRow>(
          `SELECT ${BALL_COLUMNS} FROM balls
            WHERE match_id = $1 AND seq > $2 AND seq <= $3
            ORDER BY seq LIMIT ${REPLAY_PAGE_SIZE}`,
          [matchId, cursor, highWater],
        );
        if (rows.length === 0) {
          break;
        }
        for (const row of rows) {
          const ball = toBall(row);
          // Paced: wait while the fan's socket has a lot waiting. Live balls meanwhile go
          // to connection.buffer, as for any replay.
          const { socket } = connection;
          if (socket.bufferedAmount > REPLAY_PAUSE_BYTES && !(await drained(socket, drainWaitMs))) {
            if (socket.readyState === WebSocket.OPEN) {
              hub.drop(connection, `replay not read for ${drainWaitMs} ms`);
            }
            return;
          }
          gap ||= ball.seq > next;
          // hub.send records connection.lastSentSeq. false = the fan was dropped or left.
          if (!hub.send(connection, ball.seq, ballFrame(ball))) {
            return;
          }
          count++;
          cursor = ball.seq;
          next = ball.seq + 1;
        }
      }

      // 4. Flush, with no await from here until replaying = false (in finally): a ball
      //    broadcast in between would land in a buffer nobody flushes. The buffer is in seq
      //    order already (balls are broadcast in commit order). Skip what the backlog sent,
      //    and what the fan already had (seq <= since): with an empty backlog lastSentSeq is
      //    still 0, so a late copy of the fan's own last ball went out and was counted, and
      //    the page said "Caught up on 1 delivery" (26 Dec). A since above the high-water
      //    mark is from before a database reset and says nothing about these seqs.
      const alreadyHad = since <= highWater ? since : 0;
      for (const { seq, frame } of connection.buffer) {
        if (seq <= alreadyHad || seq <= connection.lastSentSeq) {
          continue;
        }
        gap ||= seq > next;
        if (!hub.send(connection, seq, frame)) {
          return;
        }
        count++;
        next = seq + 1;
      }
      // Balls up to the high-water mark existed but none came back: retention deleted them.
      gap ||= next <= highWater;
      // Still synchronous with the flush. A failed replay must never signal completion.
      hub.replayDone(connection, count, gap);
    } finally {
      // 5. Live. Also runs on an error or a dropped fan, so the buffer never outlives the
      //    replay.
      connection.buffer = [];
      connection.replaying = false;
    }
  };
}
