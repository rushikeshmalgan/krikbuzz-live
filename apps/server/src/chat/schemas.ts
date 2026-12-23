// Body and query validation for the chat routes. Each rule has a readable message, because the
// API returns the first failing rule's message to the client.
import { z } from 'zod';

export const MAX_CHAT_LENGTH = 280;
export const DEFAULT_CHAT_LIMIT = 50;
export const MAX_CHAT_LIMIT = 100;

const LENGTH_MESSAGE = `text must be 1–${MAX_CHAT_LENGTH} characters`;
const LIMIT_MESSAGE = `limit must be an integer from 1 to ${MAX_CHAT_LIMIT}`;

// Counts characters as Postgres' length() does (Unicode code points), so the CHECK on
// chat_messages.text never refuses what passed here. JS's .length counts an emoji twice.
function characterCount(value: string): number {
  return [...value].length;
}

// { text } is the brief's body. Trimmed first, so "   " is empty and refused.
export const chatBodySchema = z.object(
  {
    text: z
      .string({ error: 'text must be a string' })
      .trim()
      // Postgres text can't store the NUL character: refused here instead of a 500 at the insert.
      .refine((value) => !value.includes('\u0000'), 'text must not contain the NUL character')
      .refine((value) => {
        const count = characterCount(value);
        return count >= 1 && count <= MAX_CHAT_LENGTH;
      }, LENGTH_MESSAGE),
  },
  { error: 'Request body must be a JSON object' },
);

// ?limit=<n> for GET: digits only (no sign, decimal point or exponent), at most 3 of them, then
// 1 to 100. z.string() also rejects ?limit=1&limit=2 (an array).
export const chatQuerySchema = z.object({
  limit: z
    .string({ error: LIMIT_MESSAGE })
    .regex(/^\d{1,3}$/, LIMIT_MESSAGE)
    .default(String(DEFAULT_CHAT_LIMIT))
    .transform(Number)
    .refine((limit) => limit >= 1 && limit <= MAX_CHAT_LIMIT, LIMIT_MESSAGE),
});
