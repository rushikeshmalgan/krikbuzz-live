// SQL for chat (parameterised only): store a message, read the recent ones.
import pg, { type Pool } from 'pg';
import { AppError } from '../http/errors.js';

// The API shape (API_SPEC: { "id", "user": { "id", "name" }, "text", "createdAt" }). The
// WebSocket sends the same object with "type": "chat" in front.
export interface ChatMessage {
  id: number;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

interface ChatRow {
  id: string; // bigserial: pg returns it as a string
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

function toChatMessage(row: ChatRow): ChatMessage {
  return {
    // Number() is exact up to 2^53 messages.
    id: Number(row.id),
    user: { id: row.user_id, name: row.name },
    text: row.text,
    createdAt: row.created_at.toISOString(),
  };
}

// A token can outlive its user (as for predictions): the foreign key then refuses the insert
// (23503), which is an authentication problem, not a server error.
const USER_EXISTS = 'chat_messages_user_id_fkey';

// One statement, so one round trip:
// - INSERT ... SELECT takes its row from the match, so an unknown match inserts nothing and
//   returns no row (404), with no separate check.
// - The sender's name comes from users in the same statement (the token holds only the id).
const INSERT_MESSAGE = `
  WITH inserted AS (
    INSERT INTO chat_messages (match_id, user_id, text)
    SELECT id, $2, $3 FROM matches WHERE id = $1
    RETURNING id, user_id, text, created_at
  )
  SELECT inserted.id, inserted.user_id, users.name, inserted.text, inserted.created_at
  FROM inserted JOIN users ON users.id = inserted.user_id`;

// Returns the stored message, or null if the match doesn't exist.
export async function insertChatMessage(
  pool: Pool,
  { matchId, userId, text }: { matchId: string; userId: string; text: string },
): Promise<ChatMessage | null> {
  try {
    const { rows } = await pool.query<ChatRow>(INSERT_MESSAGE, [matchId, userId, text]);
    const row = rows[0];
    return row === undefined ? null : toChatMessage(row);
  } catch (error) {
    if (
      error instanceof pg.DatabaseError &&
      error.code === '23503' &&
      error.constraint === USER_EXISTS
    ) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }
    throw error;
  }
}

// The newest `limit` messages, newest last (the order a chat panel shows them in), or null if
// the match doesn't exist. Ordered like the index chat_match_idx (match_id, created_at DESC).
export async function recentChatMessages(
  pool: Pool,
  matchId: string,
  limit: number,
): Promise<ChatMessage[] | null> {
  const { rows } = await pool.query<ChatRow>(
    `SELECT c.id, c.user_id, u.name, c.text, c.created_at
     FROM chat_messages c JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT $2`,
    [matchId, limit],
  );
  if (rows.length === 0) {
    // Only now is a second query needed: no messages, or no such match?
    const match = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
    return match.rows.length === 0 ? null : [];
  }
  return rows.reverse().map(toChatMessage);
}
