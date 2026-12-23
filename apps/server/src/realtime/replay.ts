import type { FanConnection } from './hub.js';

// =========================================================================================
// YOURS (T-007): the reconnect replay. connection.ts calls this once per fan, right after
// the fan joins its match room. It does nothing yet: a fan gets live balls from the moment
// it joins, and since is stored on the connection but not used.
//
// Design (API_SPEC "Replay on connect") and how the connection state supports it:
//
// 1. Buffer first. Add two fields to FanConnection (hub.ts):
//      replaying: boolean;                        // true while the backlog is being sent
//      buffer: { seq: number; frame: string }[];  // live balls held back meanwhile
//    In hub.broadcastBall, before send(...): if connection.replaying, push
//    { seq: ball.seq, frame } to connection.buffer and go to the next fan. frame is the
//    string already built once for the whole room, so buffering costs no extra stringify.
//    Set connection.replaying = true as the FIRST statement here, before any await:
//    connection.ts calls this in the same synchronous step as hub.join, so no ball can be
//    broadcast to the fan between joining and the flag going up.
// 2. High-water mark: SELECT last_seq FROM matches WHERE id = $1. Every ball up to it is
//    already in the database. Every later ball reaches the buffer: it commits after this
//    read, so after the flag went up, and the hub broadcasts only after the commit.
// 3. Backlog: SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2
//    AND seq <= $3 ORDER BY seq LIMIT 500, repeated from the last seq sent until the
//    high-water mark. Send each with hub.send(connection, ball.seq, ballFrame(toBall(row))):
//    that applies the backpressure check and updates connection.lastSentSeq. Stop when it
//    returns false (the fan was dropped). Retention keeps under two cycles (at most about
//    150 balls, under 100 KB), so one batch always suffices today and stays below the
//    256 KiB backpressure limit.
// 4. Flush: send the buffered frames in seq order, skipping seq <= connection.lastSentSeq
//    (a ball committed after the join but before step 2 is in both the backlog and the
//    buffer), then empty the buffer and set replaying = false. No await between the flush
//    and replaying = false: a ball broadcast in between would land in a buffer nobody
//    flushes.
// 5. Errors: let them throw. connection.ts logs the error type, closes the socket with
//    1011, and the close event removes the fan from the room; the client reconnects.
//
// It will need the pool for steps 2 and 3, and the hub for hub.send: add them as
// parameters (both are in scope at the call site in connection.ts). Also decide what
// since = null means (a first visit: live only?) and what to do with a since above the
// high-water mark (a client that saw a database from before a reset).
// =========================================================================================
export function replayMissed(
  _connection: FanConnection,
  _matchId: string,
  _since: number | null,
): Promise<void> {
  return Promise.resolve();
}
