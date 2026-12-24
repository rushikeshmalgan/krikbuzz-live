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

// Match the server's trimmed Unicode code point count, including emoji.
export function messageLength(draft: string) {
  return [...draft.trim()].length;
}
