// The viewer-count throttle (pure timing, fake timers): leading message, one trailing message
// with the latest count, at most one per interval, separate matches, no timer left behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createViewerThrottle } from './viewers.js';

const INTERVAL = 2000;

function setup() {
  const counts = new Map<string, number>();
  const sent: { matchId: string; count: number; at: number }[] = [];
  const throttle = createViewerThrottle({
    intervalMs: INTERVAL,
    count: (matchId) => counts.get(matchId) ?? 0,
    send: (matchId, count) => sent.push({ matchId, count, at: Date.now() }),
  });
  // A join or leave: the room size changes, then the hub reports it.
  const change = (matchId: string, count: number) => {
    counts.set(matchId, count);
    throttle.changed(matchId);
  };
  return { throttle, sent, change };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('viewer count throttle', () => {
  it('sends the first viewer at once', () => {
    const { sent, change } = setup();
    change('demo', 1);
    expect(sent).toEqual([{ matchId: 'demo', count: 1, at: 0 }]);
  });

  it('folds a burst of 50 joins into one message at once and one at the end of the window', () => {
    const { sent, change } = setup();
    for (let n = 1; n <= 50; n++) {
      change('demo', n);
      vi.advanceTimersByTime(10);
    }
    expect(sent.map((m) => m.count)).toEqual([1]);
    vi.advanceTimersByTime(INTERVAL);
    expect(sent).toEqual([
      { matchId: 'demo', count: 1, at: 0 },
      { matchId: 'demo', count: 50, at: INTERVAL },
    ]);
  });

  it('always ends on the real count, also after rapid joins and leaves down to zero', () => {
    const { sent, change } = setup();
    change('demo', 1);
    change('demo', 2);
    change('demo', 1);
    change('demo', 0);
    vi.advanceTimersByTime(INTERVAL * 3);
    expect(sent.map((m) => m.count)).toEqual([1, 0]);
    expect(sent.at(-1)?.count).toBe(0);
  });

  it('never sends more than one message per interval while changes keep coming', () => {
    const { sent, change } = setup();
    for (let ms = 0; ms < 10_000; ms += 100) {
      change('demo', ms / 100);
      vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(INTERVAL);
    const gaps = sent.slice(1).map((m, i) => m.at - sent[i]!.at);
    expect(gaps.every((gap) => gap >= INTERVAL)).toBe(true);
    expect(sent.at(-1)?.count).toBe(99);
  });

  it('keeps matches apart', () => {
    const { sent, change } = setup();
    change('demo', 3);
    change('other', 1);
    change('demo', 4);
    vi.advanceTimersByTime(INTERVAL);
    expect(sent.map(({ matchId, count }) => `${matchId}:${count}`)).toEqual([
      'demo:3',
      'other:1',
      'demo:4',
    ]);
  });

  it('leaves no timer behind once a match is quiet, and stop() cancels a pending window', () => {
    const { throttle, sent, change } = setup();
    change('demo', 1);
    vi.advanceTimersByTime(INTERVAL);
    expect(vi.getTimerCount()).toBe(0);

    change('demo', 2);
    change('demo', 3);
    throttle.stop();
    vi.advanceTimersByTime(INTERVAL * 2);
    expect(vi.getTimerCount()).toBe(0);
    expect(sent.map((m) => m.count)).toEqual([1, 2]);
  });
});
