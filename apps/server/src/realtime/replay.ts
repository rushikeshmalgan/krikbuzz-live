// The reconnect replay (T-007). connection.ts calls it once per fan, in the same synchronous
// step as hub.join. It sends the balls the fan missed (seq > since), then switches the fan to
// live. Live balls that arrive meanwhile wait in connection.buffer (hub.broadcastBall), so
// there is no gap between "read the history" and "listen for new balls"; the overlap is
// removed by seq.
//
// Decisions:
// - since = null: a first visit. Live only, no replay.
// - since >= the latest ball (including a since from before a database reset): nothing to
//   replay; the fan goes live with whatever was buffered.
// - since older than the retained history: the query simply starts at the oldest ball kept.
// - Errors throw: connection.ts closes the socket with 1011 and the client reconnects.
import type { Pool } from 'pg';
import { BALL_COLUMNS, toBall, type BallRow } from '../matches/views.js';
import type { ReplayFn } from './connection.js';
import { ballFrame, type Hub } from './hub.js';

// Balls per query. Retention keeps under two cycles (about 150 balls), so one page is the
// norm; the loop exists so a longer history cannot become one huge read and burst.
export const REPLAY_PAGE_SIZE = 500;

export function createReplay(pool: Pool, hub: Hub): ReplayFn {
  return async function replayMissed(connection, matchId, since) {
    if (since === null) {
      return;
    }
    // 1. Buffer first, before any await: from here on every live ball for this fan goes to
    //    connection.buffer instead of the socket.
    connection.replaying = true;
    let count = 0;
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
          // hub.send records connection.lastSentSeq. false = the fan was dropped or left.
          if (!hub.send(connection, ball.seq, ballFrame(ball))) {
            return;
          }
          count++;
          cursor = ball.seq;
        }
      }

      // 4. Flush, with no await from here until replaying = false (in finally): a ball
      //    broadcast in between would land in a buffer nobody flushes. The buffer is in seq
      //    order already (balls are broadcast in commit order). Skip what the backlog sent.
      for (const { seq, frame } of connection.buffer) {
        if (seq <= connection.lastSentSeq) {
          continue;
        }
        if (!hub.send(connection, seq, frame)) {
          return;
        }
        count++;
      }
      // Still synchronous with the flush. A failed replay must never signal completion.
      hub.replayDone(connection, count);
    } finally {
      // 5. Live. Also runs on an error or a dropped fan, so the buffer never outlives the
      //    replay.
      connection.buffer = [];
      connection.replaying = false;
    }
  };
}
