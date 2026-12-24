// Chat moderation (FR-CHAT-03) behind one interface, so the route never knows which check ran.
// The word list first, then, when an LLM is configured, the LLM check (llm-moderator.ts);
// server.ts builds the chain. Without an LLM, the word list alone.
import { errorLabel } from '../log.js';
import { containsBlockedWord } from './word-list.js';

export type Verdict = 'allow' | 'block';

export interface Moderator {
  // `signal` is aborted when the caller stops waiting (the timeout below): an LLM moderator
  // should pass it to its HTTP request, so the request is cancelled too.
  moderate(text: string, signal?: AbortSignal): Promise<Verdict>;
}

// TASKS T-013: the LLM gets 3 s; after that the word list's answer stands.
export const LLM_TIMEOUT_MS = 3000;

// Waits for the LLM's verdict for at most timeoutMs; throws a TimeoutError after that.
async function askInTime(llm: Moderator, text: string, timeoutMs: number): Promise<Verdict> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`The LLM moderator did not answer within ${timeoutMs} ms`);
      error.name = 'TimeoutError';
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    // Promise.race also handles a late rejection of the losing promise, so a request that
    // fails after the timeout can't become an unhandled rejection.
    return await Promise.race([llm.moderate(text, controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export function createModerator({
  llm,
  timeoutMs = LLM_TIMEOUT_MS,
}: { llm?: Moderator; timeoutMs?: number } = {}): Moderator {
  return {
    async moderate(text) {
      // 1. The word list: no network, so it always answers, and abuse it knows never costs an
      //    LLM call.
      if (containsBlockedWord(text)) {
        return 'block';
      }
      if (llm === undefined) {
        return 'allow';
      }
      // 2. The LLM, for abuse a word list can't see. Slow, down or broken: the word list has
      //    already passed the text, so it is allowed. Chat never waits longer than timeoutMs.
      try {
        return await askInTime(llm, text, timeoutMs);
      } catch (error) {
        console.error(`Moderation fell back to the word list: ${errorLabel(error)}`);
        return 'allow';
      }
    },
  };
}
