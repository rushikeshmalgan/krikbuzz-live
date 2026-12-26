import { describe, expect, it } from 'vitest';
import { createLeaderboardCache, type LeaderboardEntry, withRanks } from './leaderboard.js';

// The query hands over the fans sorted by points (highest first), then a stable order.
const fans = (...points: number[]) =>
  points.map((each, i) => ({ name: String.fromCharCode(65 + i), points: each }));

describe('withRanks (ties share a rank: 1, 2, 2, 4)', () => {
  it('gives equal totals the same rank, and the next total the rank after the tied places', () => {
    expect(withRanks(fans(13, 10, 10, 3)).map((e) => [e.rank, e.name])).toEqual([
      [1, 'A'],
      [2, 'B'],
      [2, 'C'],
      [4, 'D'],
    ]);
  });

  it('handles a three-way tie in the middle and a tie at the top', () => {
    expect(withRanks(fans(20, 7, 7, 7, 0)).map((e) => e.rank)).toEqual([1, 2, 2, 2, 5]);
    expect(withRanks(fans(10, 10, 3)).map((e) => e.rank)).toEqual([1, 1, 3]);
  });

  it('everyone level: everyone is first', () => {
    expect(withRanks(fans(0, 0, 0)).map((e) => e.rank)).toEqual([1, 1, 1]);
  });

  it('keeps the order and the fields it was given, with rank first', () => {
    const ranked = withRanks([{ userId: 'u1', name: 'Asha', points: 13 }]);

    expect(ranked).toEqual([{ rank: 1, userId: 'u1', name: 'Asha', points: 13 }]);
    expect(Object.keys(ranked[0] ?? {})).toEqual(['rank', 'userId', 'name', 'points']);
  });

  it('an empty list stays empty', () => {
    expect(withRanks([])).toEqual([]);
  });
});

// The cache in front of GET /leaderboard (26 Dec), with a fake read that counts its calls and
// answers when the test says. The real read and the wiring are covered against the test
// database in leaderboard.integration.test.ts.
function fakeRead() {
  const answers: {
    matchId: string;
    resolve: (v: LeaderboardEntry[] | null) => void;
    reject: (e: Error) => void;
  }[] = [];
  return {
    answers,
    load: (matchId: string) =>
      new Promise<LeaderboardEntry[] | null>((resolve, reject) => {
        answers.push({ matchId, resolve, reject });
      }),
  };
}

const board = (points: number): LeaderboardEntry[] => [
  {
    rank: 1,
    userId: 'u1',
    name: 'Asha',
    points,
    predictions: 1,
    exact: points === 10 ? 1 : 0,
    close: 0,
  },
];

describe('createLeaderboardCache: one read per match until its next scored over', () => {
  it('reads once, and every later get answers from memory', async () => {
    const read = fakeRead();
    const cache = createLeaderboardCache(read.load);

    const first = cache.get('demo');
    read.answers[0]?.resolve(board(10));
    expect(await first).toEqual(board(10));
    expect(await cache.get('demo')).toEqual(board(10));
    expect(await cache.get('demo')).toEqual(board(10));
    expect(read.answers).toHaveLength(1);
  });

  it('gets that arrive together share the one read', async () => {
    const read = fakeRead();
    const cache = createLeaderboardCache(read.load);

    const both = Promise.all([cache.get('demo'), cache.get('demo')]);
    expect(read.answers).toHaveLength(1);
    read.answers[0]?.resolve(board(3));
    expect(await both).toEqual([board(3), board(3)]);
  });

  it('after a scored over of that match it reads again; another match keeps its board', async () => {
    const read = fakeRead();
    const cache = createLeaderboardCache(read.load);
    const demo = cache.get('demo');
    const other = cache.get('other');
    read.answers[0]?.resolve(board(3));
    read.answers[1]?.resolve(board(10));
    await Promise.all([demo, other]);

    cache.overScored('demo');
    const again = cache.get('demo');
    expect(read.answers.map((answer) => answer.matchId)).toEqual(['demo', 'other', 'demo']);
    read.answers[2]?.resolve(board(13));
    expect(await again).toEqual(board(13));
    expect(await cache.get('other')).toEqual(board(10));
    expect(read.answers).toHaveLength(3);
  });

  it('a read that began before the scored over is not kept for later gets', async () => {
    const read = fakeRead();
    const cache = createLeaderboardCache(read.load);

    const before = cache.get('demo');
    cache.overScored('demo');
    read.answers[0]?.resolve(board(3)); // the points as they were before the over
    expect(await before).toEqual(board(3));
    const after = cache.get('demo');
    expect(read.answers).toHaveLength(2);
    read.answers[1]?.resolve(board(13));
    expect(await after).toEqual(board(13));
  });

  it('keeps neither an unknown match (null) nor a failed read: the next get reads again', async () => {
    const read = fakeRead();
    const cache = createLeaderboardCache(read.load);

    const unknown = cache.get('nope');
    read.answers[0]?.resolve(null);
    expect(await unknown).toBeNull();
    const failed = cache.get('demo');
    read.answers[1]?.reject(new Error('connection lost'));
    await expect(failed).rejects.toThrow('connection lost');

    const retried = [cache.get('nope'), cache.get('demo')];
    expect(read.answers.map((answer) => answer.matchId)).toEqual(['nope', 'demo', 'nope', 'demo']);
    read.answers[2]?.resolve(null);
    read.answers[3]?.resolve(board(10));
    expect(await Promise.all(retried)).toEqual([null, board(10)]);
  });
});
