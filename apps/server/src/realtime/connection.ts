// What happens to each WebSocket after the upgrade at /ws: check the query, check that the
// match exists, join its room, then run the reconnect replay.
// Close codes (API_SPEC): 4000 bad parameters, 4004 unknown match, 1011 server error.
import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { WebSocket } from 'ws';
import { errorLabel } from '../log.js';
import { createFanConnection, type FanConnection, type Hub } from './hub.js';
import { parseWsParams } from './params.js';
import { createReplay } from './replay.js';

export const CLOSE_BAD_PARAMS = 4000;
export const CLOSE_UNKNOWN_MATCH = 4004;
export const CLOSE_SERVER_ERROR = 1011;

export type ReplayFn = (
  connection: FanConnection,
  matchId: string,
  since: number | null,
) => Promise<void>;

export interface ConnectionHandlerOptions {
  pool: Pool;
  hub: Hub;
  // Tests pass their own to see how it is called; the server uses createReplay(pool, hub).
  replay?: ReplayFn;
}

// A close frame only makes sense on an open socket (the fan may have left already).
function closeIfOpen(socket: WebSocket, code: number, reason: string): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.close(code, reason);
  }
}

export function createConnectionHandler({
  pool,
  hub,
  replay = createReplay(pool, hub),
}: ConnectionHandlerOptions): (socket: WebSocket, request: IncomingMessage) => void {
  async function admit(socket: WebSocket, matchId: string, since: number | null): Promise<void> {
    // A primary-key lookup: is there such a match?
    const { rows } = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
    if (rows.length === 0) {
      closeIfOpen(socket, CLOSE_UNKNOWN_MATCH, 'Unknown match');
      return;
    }
    // The fan may have left while the database was answering: nothing to join then.
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const connection = createFanConnection(socket, matchId, since);
    socket.on('pong', () => {
      connection.alive = true;
    });
    socket.on('close', () => {
      hub.leave(connection);
    });
    hub.join(connection);
    // No await between hub.join and this call, so no ball can be broadcast to the fan in
    // between: the replay's first statement runs before any other event (see replay.ts).
    await replay(connection, matchId, since);
  }

  return function onConnection(socket, request) {
    // Required: without an 'error' listener, one malformed frame from a client (invalid
    // UTF-8, a message over maxPayload) is an uncaught exception that ends the process.
    // ws has already closed this socket with the matching code (1007, 1009 ...), so there
    // is nothing else to do here.
    socket.on('error', () => undefined);

    const parsed = parseWsParams(request.url);
    if (!parsed.ok) {
      socket.close(CLOSE_BAD_PARAMS, parsed.reason);
      return;
    }
    admit(socket, parsed.params.matchId, parsed.params.since).catch((error: unknown) => {
      // The database failed (the match check or the replay). The fan can reconnect; its
      // close event, if it had joined, removes it from the room.
      console.error(`WebSocket connection failed: ${errorLabel(error)}`);
      closeIfOpen(socket, CLOSE_SERVER_ERROR, 'Server error');
    });
  };
}
