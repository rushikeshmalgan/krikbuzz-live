import { expect, it } from 'vitest';
import {
  chatNotice,
  mergeMessages,
  messageLength,
  withOutgoing,
  type ChatMessage,
  type Outgoing,
} from './chat-messages';

it('shows the countdown but speaks the whole wait once: the spoken text never changes while it runs', () => {
  const start = chatNotice({ wait: 10, total: 10, error: '', tooLong: false });
  const later = chatNotice({ wait: 3, total: 10, error: '', tooLong: false });

  expect(start).toEqual({
    shown: 'Wait 10s before sending',
    spoken: 'Too many messages. You can send again in 10 seconds.',
  });
  expect(later.shown).toBe('Wait 3s before sending');
  expect(later.spoken).toBe(start.spoken);
});

it('shows and speaks an error or a too-long message the same way, and nothing otherwise', () => {
  expect(chatNotice({ wait: 0, total: 0, error: 'Message blocked', tooLong: false })).toEqual({
    shown: 'Message blocked',
    spoken: 'Message blocked',
  });
  expect(chatNotice({ wait: 0, total: 0, error: '', tooLong: true })).toEqual({
    shown: 'Message too long',
    spoken: 'Message too long',
  });
  expect(chatNotice({ wait: 0, total: 0, error: '', tooLong: false })).toEqual({
    shown: '',
    spoken: '',
  });
});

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

const asha = { id: 'u1', name: 'Asha' };
const at = '2026-12-27T08:00:00.000Z';

function waiting(text: string, before: number[]): Outgoing {
  return { id: -1, user: asha, text, createdAt: at, before: new Set(before) };
}

it('shows a message on its way after the confirmed ones', () => {
  const shot: ChatMessage = { id: 1, user: asha, text: 'Great shot', createdAt: at };
  const six = waiting('Six!', [1]);
  expect(withOutgoing([shot], [six])).toEqual([shot, six]);
});

it('drops a message on its way once its own copy is on screen, even over the socket first', () => {
  const shot: ChatMessage = { id: 1, user: asha, text: 'Great shot', createdAt: at };
  const echoed: ChatMessage = { id: 2, user: asha, text: 'Six!', createdAt: at };
  expect(withOutgoing([shot, echoed], [waiting('Six!', [1])])).toEqual([shot, echoed]);
});

it('keeps a message on its way when the same text was already there, or came from someone else', () => {
  const earlier: ChatMessage = { id: 1, user: asha, text: 'Six!', createdAt: at };
  const ben: ChatMessage = { id: 2, user: { id: 'u2', name: 'Ben' }, text: 'Six!', createdAt: at };
  const six = waiting('Six!', [1]);
  expect(withOutgoing([earlier, ben], [six])).toEqual([earlier, ben, six]);
});
