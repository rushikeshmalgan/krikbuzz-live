import { api, ApiError, type Session } from './api';
import { messageLength } from './chat-messages';

// POST /api/matches/:id/ask takes 1–300 characters, trimmed and counted in Unicode characters.
export const QUESTION_MAX = 300;

export const questionLength = messageLength;

// The panel's status line, shown and spoken (as chatNotice): what is happening now, or why
// nothing can happen yet. The wait is read out once, with its full length, not every second.
export function askNotice({
  pending,
  wait,
  total,
  error,
  tooLong,
}: {
  pending: boolean;
  wait: number;
  total: number;
  error: string;
  tooLong: boolean;
}) {
  if (pending) return { shown: 'Thinking…', spoken: 'Thinking…' };
  if (wait > 0) {
    return {
      shown: `You can ask again in ${wait}s (5 questions a minute)`,
      spoken: `You can ask again in ${total} seconds (5 questions a minute).`,
    };
  }
  const text = error || (tooLong ? 'Question too long' : '');
  return { shown: text, spoken: text };
}

// What the panel shows for one question.
export type AskOutcome =
  | { kind: 'answer'; answer: string }
  | { kind: 'wait'; seconds: number }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string };

const RETRY = 'Couldn’t get an answer. Try again.';

export async function askQuestion(session: Session, question: string): Promise<AskOutcome> {
  try {
    const { answer } = await api<{ answer: string }>('/api/matches/demo/ask', {
      token: session.token,
      body: { question },
    });
    return { kind: 'answer', answer };
  } catch (error) {
    if (error instanceof ApiError) {
      // 5 questions a minute per fan: wait as long as the server says, else the whole minute.
      if (error.status === 429) return { kind: 'wait', seconds: error.retryAfter ?? 60 };
      // api() has already told the account, which shows Sign in again.
      if (error.status === 401) return { kind: 'signed-out' };
      // The server's reason is written for fans (e.g. the length rule).
      if (error.status === 400) return { kind: 'error', message: error.message };
    }
    // A server error or no connection: no internals, just a retry.
    return { kind: 'error', message: RETRY };
  }
}
