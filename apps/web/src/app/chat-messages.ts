export type ChatMessage = {
  id: number;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
};

// History, the socket broadcast and the POST response can arrive in any order.
// Use the database ID, even if a fan posts the same text twice.
export function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]) {
  const byId = new Map<number, ChatMessage>();
  for (const item of [...existing, ...incoming]) byId.set(item.id, item);
  return [...byId.values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
    .slice(-50);
}

// A fan's own message on its way (27 Dec): shown at once, before the server answers, because the
// moderation check can take up to 3 s. Its id is below 0, so it never meets a database id.
// `before` holds the ids on screen when it was sent.
export type Outgoing = ChatMessage & { before: ReadonlySet<number> };

// The confirmed messages, then the ones still on their way. The socket can bring a message back
// before the POST answers: a confirmed message from the same sender with the same text that was
// not on screen at sending time is that copy, so the one on its way steps aside and never doubles.
export function withOutgoing(confirmed: ChatMessage[], outgoing: Outgoing[]) {
  const waiting = outgoing.filter(
    (item) =>
      !confirmed.some(
        (message) =>
          !item.before.has(message.id) &&
          message.user.id === item.user.id &&
          message.text === item.text,
      ),
  );
  return [...confirmed, ...waiting];
}

// Match the server's trimmed Unicode code point count, including emoji.
export function messageLength(draft: string) {
  return [...draft.trim()].length;
}

// The composer's status line: what is shown, and what a screen reader hears. The countdown
// changes every second, so it is shown but not read out every second: the spoken text gives the
// whole wait once, when it starts, and stays the same until the wait ends.
export function chatNotice({
  wait,
  total,
  error,
  tooLong,
}: {
  wait: number;
  total: number;
  error: string;
  tooLong: boolean;
}) {
  if (wait > 0) {
    return {
      shown: `Wait ${wait}s before sending`,
      spoken: `Too many messages. You can send again in ${total} seconds.`,
    };
  }
  const text = error || (tooLong ? 'Message too long' : '');
  return { shown: text, spoken: text };
}
