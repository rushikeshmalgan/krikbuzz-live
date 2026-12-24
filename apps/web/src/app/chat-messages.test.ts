import { expect, it } from 'vitest';
import { mergeMessages, messageLength, type ChatMessage } from './chat-messages';

function message(id: number, second = 0): ChatMessage {
  return {
    id,
    user: { id: 'fan', name: 'Fan' },
    text: 'Great catch!',
    createdAt: new Date(second * 1000).toISOString(),
  };
}

it('merges earlier history, live broadcasts and sender echoes by ID in server order', () => {
  const incoming = [message(4, 1), message(2, 2)];
  const history = [message(1), message(3, 1), message(4, 1)];
  const withEcho = mergeMessages(incoming, [message(2, 2)]);
  expect(mergeMessages(withEcho, history).map((row) => row.id)).toEqual([1, 3, 4, 2]);
  expect(mergeMessages(history, withEcho)).toEqual(mergeMessages(withEcho, history));
});

it('retains the newest 50 unique messages', () => {
  const recent = Array.from({ length: 50 }, (_, i) => message(i + 1));
  const messages = mergeMessages(recent, [message(51), message(51)]);
  expect(messages).toEqual([...recent.slice(1), message(51)]);
});

it('counts characters after trimming without double-counting emoji', () => {
  expect(messageLength('  \n')).toBe(0);
  expect(messageLength('  ' + '🏏'.repeat(280) + '  ')).toBe(280);
  expect(messageLength('🏏'.repeat(281))).toBe(281);
});
