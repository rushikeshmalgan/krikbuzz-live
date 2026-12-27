// The WebSocket hub: one room per match, the live ball broadcast, backpressure, the
// heartbeat and the connected-fan count. No database code here: server.ts calls
// broadcastBall after each ball's commit, predictions/live.ts calls broadcast after a scored
// over, and connection.ts adds and removes fans.
import { WebSocket } from 'ws';
import { errorLabel } from '../log.js';
import type { Ball } from '../matches/views.js';
import { createViewerThrottle, VIEWERS_INTERVAL_MS } from './viewers.js';

// What the hub needs from a socket. A ws WebSocket fits; the unit tests pass a fake.
export interface FanSocket {
  readonly readyState: number;
  // Bytes queued on this socket that the network has not taken yet.
  readonly bufferedAmount: number;
  send(data: string): void;
  ping(): void;
  terminate(): void;
}

// One open WebSocket of one fan: what the hub, and later the replay, know about it.
export interface FanConnection {
  readonly socket: FanSocket;
  readonly matchId: string;
  // The client's ?since=: the reconnect replay (replay.ts) sends the balls after it.
  readonly since: number | null;
  // Set false when a ping goes out, back to true when the pong comes in (connection.ts).
  alive: boolean;
  // The highest seq sent to this fan; 0 = none yet. The replay deduplicates with it.
  lastSentSeq: number;
  // True while replay.ts sends the backlog; live balls wait in buffer meanwhile.
  replaying: boolean;
  buffer: { seq: number; frame: string }[];
}

export function createFanConnection(
  socket: FanSocket,
  matchId: string,
  since: number | null,
): FanConnection {
  return { socket, matchId, since, alive: true, lastSentSeq: 0, replaying: false, buffer: [] };
}

// The contract's ball message: {"type":"ball","seq":...,...Ball,"sentAt":...}, built once per
// ball. sentAt is when this server sends it, on its own clock (a replayed ball gets the time
// of the replay); createdAt stays the time the ball was bowled. Their difference is the
// server's share of the delay, measured on one clock.
export function ballFrame(ball: Ball): string {
  return JSON.stringify({ type: 'ball', ...ball, sentAt: new Date().toISOString() });
}

// Heartbeat: a ping to every fan every 5 s; browsers and the ws library answer with a pong
// on their own. A fan that has not answered the previous ping is dropped: a phone that lost
// signal or a closed laptop may never end its TCP connection, and it would stay in the room
// forever, counted as a fan (the count decides whether AI commentary runs) and sent every
// ball. The pings also keep proxies from closing a connection that is quiet while the
// match is stopped.
// 5 s since 27 Dec (30 s before): a silent fan now leaves within 5 to 10 s, where the pings
// reach it (locally and in the tests). Behind Render's proxy they don't: the proxy answers them
// itself (measured 27 Dec: a socket that never answered got no ping in 75 s, and stayed). So
// the web app closes its socket when the page is hidden (web feed.ts), and a closed tab leaves
// at once. The cost is one tiny frame per fan every 5 s. A fan whose pong takes longer than
// 5 s is dropped, reconnects with since, and the replay fills the gap.
export const HEARTBEAT_MS = 5_000;

// Backpressure: send() never blocks. A fan that reads slowly only makes its own queue
// (bufferedAmount) grow, so it does not hold up the other fans' sends; but that queue lives
// in this process's memory, and enough of it would slow the whole process and every fan
// with it. Past the limit the fan is dropped. Skipping balls instead would leave a silent
// gap in its feed, which the contract forbids; a dropped fan reconnects with since and the
// replay fills the gap. 256 KiB is about 650 balls (a ball frame is about 400 bytes). A
// healthy fan has almost nothing waiting. A long replay (3 hours of balls since 26 Dec) waits
// for the fan's queue to drain as it goes (replay.ts), so it stays below the limit too.
export const MAX_BUFFERED_BYTES = 256 * 1024;

// Live balls held for one fan while its replay runs. A replay takes well under a second, so
// 1000 balls (about 40 minutes of play) means it is stuck: drop the fan, it reconnects.
export const MAX_REPLAY_BUFFER = 1000;

// A server -> client message other than a ball: a JSON object whose "type" names it.
export type OutgoingMessage = { readonly type: string } & Readonly<Record<string, unknown>>;

export interface HubOptions {
  heartbeatMs?: number;
  // At most one viewers message per match in this time (viewers.ts).
  viewersIntervalMs?: number;
  maxBufferedBytes?: number;
  maxReplayBuffer?: number;
}

export interface Hub {
  join(connection: FanConnection): void;
  // Safe to call twice: a dropped fan's close event calls it again.
  leave(connection: FanConnection): void;
  // Open sockets watching the match (two tabs count as two). T-014 calls the LLM only
  // while this is above 0.
  fanCount(matchId: string): number;
  // Serialises the ball once and sends the same string to every fan of its match.
  broadcastBall(ball: Ball): void;
  // Any other message (over_scored, leaderboard): serialised once and sent to every fan of the
  // match with the same checks as a ball. No seq is recorded: only balls have one, and the
  // replay orders and deduplicates balls by it, so these may go out at any point.
  broadcast(matchId: string, message: OutgoingMessage): void;
  // Sends one ball frame to one fan, with the backpressure check, and records its seq.
  // false = not sent (the socket is closing or the fan was dropped). The replay will use it.
  send(connection: FanConnection, seq: number, frame: string): boolean;
  // Only this fan gets the marker. It has no sequence and never moves lastSentSeq. gap (25 Dec):
  // retention had deleted balls the fan missed, so the client should reload its snapshot. The
  // field is sent only when true, so the marker is unchanged otherwise.
  replayDone(connection: FanConnection, count: number, gap?: boolean): void;
  // Drops a fan at once (the socket is terminated, so the client sees 1006 and reconnects).
  // The replay uses it for a fan that stops taking frames.
  drop(connection: FanConnection, reason: string): void;
  // One heartbeat round now; start() runs one every heartbeatMs.
  heartbeat(): void;
  start(): void;
  stop(): void;
}

export function createHub({
  heartbeatMs = HEARTBEAT_MS,
  maxBufferedBytes = MAX_BUFFERED_BYTES,
  maxReplayBuffer = MAX_REPLAY_BUFFER,
  viewersIntervalMs = VIEWERS_INTERVAL_MS,
}: HubOptions = {}): Hub {
  const rooms = new Map<string, Set<FanConnection>>();
  let timer: NodeJS.Timeout | undefined;
  // The room size is the viewer count, so it can't drift or go below 0, and a second leave
  // for the same socket changes nothing.
  const viewers = createViewerThrottle({
    intervalMs: viewersIntervalMs,
    count: (matchId) => rooms.get(matchId)?.size ?? 0,
    send: (matchId, count) => {
      broadcast(matchId, { type: 'viewers', matchId, count });
    },
  });

  function join(connection: FanConnection): void {
    let room = rooms.get(connection.matchId);
    if (room === undefined) {
      room = new Set();
      rooms.set(connection.matchId, room);
    }
    const before = room.size;
    room.add(connection);
    if (room.size !== before) {
      viewers.changed(connection.matchId);
    }
  }

  function leave(connection: FanConnection): void {
    const room = rooms.get(connection.matchId);
    if (room === undefined) {
      return;
    }
    if (!room.delete(connection)) {
      // Already gone (a dropped fan's close event): the count was updated then.
      return;
    }
    if (room.size === 0) {
      rooms.delete(connection.matchId);
    }
    viewers.changed(connection.matchId);
  }

  // terminate() ends the TCP connection at once. A polite close frame would wait behind
  // the same full queue. The client sees code 1006 and reconnects.
  function drop(connection: FanConnection, reason: string): void {
    leave(connection);
    connection.socket.terminate();
    console.warn(`WebSocket fan dropped (${reason}): match ${connection.matchId}`);
  }

  // One frame to one fan, with the backpressure check. false = not sent.
  function deliver(connection: FanConnection, frame: string): boolean {
    const { socket } = connection;
    if (socket.readyState !== WebSocket.OPEN) {
      // Closing: its close event removes it from the room.
      return false;
    }
    if (socket.bufferedAmount > maxBufferedBytes) {
      drop(connection, `${socket.bufferedAmount} bytes waiting`);
      return false;
    }
    try {
      socket.send(frame);
    } catch (error) {
      // One broken socket must not stop the broadcast to the others.
      drop(connection, `send failed: ${errorLabel(error)}`);
      return false;
    }
    return true;
  }

  function send(connection: FanConnection, seq: number, frame: string): boolean {
    if (!deliver(connection, frame)) {
      return false;
    }
    connection.lastSentSeq = seq;
    return true;
  }

  function broadcastBall(ball: Ball): void {
    const room = rooms.get(ball.matchId);
    if (room === undefined) {
      // Nobody watches this match: nothing to serialise.
      return;
    }
    const frame = ballFrame(ball);
    // A copy, because send() can drop a fan, which removes it from the room.
    for (const connection of [...room]) {
      if (connection.replaying) {
        // replay.ts flushes this when the backlog is sent.
        if (connection.buffer.length >= maxReplayBuffer) {
          drop(connection, 'replay buffer full');
          continue;
        }
        connection.buffer.push({ seq: ball.seq, frame });
        continue;
      }
      send(connection, ball.seq, frame);
    }
  }

  function broadcast(matchId: string, message: OutgoingMessage): void {
    const room = rooms.get(matchId);
    if (room === undefined) {
      return;
    }
    const frame = JSON.stringify(message);
    for (const connection of [...room]) {
      deliver(connection, frame);
    }
  }

  function heartbeat(): void {
    for (const room of [...rooms.values()]) {
      for (const connection of [...room]) {
        if (!connection.alive) {
          drop(connection, 'no pong');
          continue;
        }
        connection.alive = false;
        try {
          connection.socket.ping();
        } catch (error) {
          // This runs in a timer: an exception escaping it would crash the process.
          drop(connection, `ping failed: ${errorLabel(error)}`);
        }
      }
    }
  }

  return {
    join,
    leave,
    fanCount: (matchId) => rooms.get(matchId)?.size ?? 0,
    broadcastBall,
    broadcast,
    send,
    replayDone(connection, count, gap = false) {
      const marker = gap ? { type: 'replay_done', count, gap } : { type: 'replay_done', count };
      deliver(connection, JSON.stringify(marker));
    },
    drop,
    heartbeat,
    start() {
      if (timer === undefined) {
        timer = setInterval(heartbeat, heartbeatMs);
      }
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
      viewers.stop();
    },
  };
}
