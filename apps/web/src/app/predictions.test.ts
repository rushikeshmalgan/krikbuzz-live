import { expect, it } from 'vitest';
import type { Ball, Match } from './match';
import { scorePicks, type SavedPick } from './pick-history';
import { nextOver, pointsFor } from './predictions';

const match: Match = {
  id: 'demo',
  teamA: 'India',
  teamB: 'Australia',
  cycle: 1,
  lastSeq: 0,
  status: 'live',
};

const wide: Ball = {
  seq: 1,
  cycle: 1,
  innings: 1,
  over: 1,
  ballInOver: 0,
  legal: false,
  runs: 0,
  extras: 1,
  extraType: 'wide',
  wicket: false,
  batter: 'Batter',
  bowler: 'Bowler',
  score: { runs: 1, wickets: 0, overs: '0.0', runRate: null },
  commentary: 'Wide.',
  commentarySource: 'template',
};

it('offers over one before play and locks it on the first delivery, even an extra', () => {
  expect(nextOver([], match)).toEqual({ cycle: 1, innings: 1, over: 1 });
  for (const extraType of ['wide', 'noball'] as const) {
    expect(nextOver([{ ...wide, extraType }], match)).toEqual({ cycle: 1, innings: 1, over: 2 });
  }
});

it('waits for missing balls and honours a reset before its first delivery', () => {
  expect(nextOver([wide], { ...match, lastSeq: 2 })).toBeNull();
  expect(nextOver([wide], { ...match, lastSeq: 1, cycle: 2 })).toEqual({
    cycle: 2,
    innings: 1,
    over: 1,
  });
});

it('offers the chase opener during the first innings final over or after an all-out', () => {
  const opener = { cycle: 1, innings: 2, over: 1 };
  expect(nextOver([{ ...wide, over: 5 }], match)).toEqual(opener);
  expect(
    nextOver(
      [
        {
          ...wide,
          legal: true,
          extraType: null,
          wicket: true,
          score: { ...wide.score, wickets: 10 },
        },
      ],
      match,
    ),
  ).toEqual(opener);
});

it('waits during the last over of a chase, then offers the next cycle', () => {
  const last: Ball = { ...wide, innings: 2, seq: 2, over: 5 };
  expect(nextOver([wide, last], match)).toBeNull();
  expect(nextOver([wide, { ...last, legal: true, extraType: null, ballInOver: 6 }], match)).toEqual(
    { cycle: 2, innings: 1, over: 1 },
  );
});

it('opens the next cycle as soon as a wide wins the match', () => {
  const win: Ball = { ...wide, innings: 2, seq: 2, score: { ...wide.score, runs: 2 } };
  expect(nextOver([wide, win], match)).toEqual({ cycle: 2, innings: 1, over: 1 });
});

it('scores exact, adjacent and distant picks against the broadcast bucket', () => {
  expect(pointsFor('6-10', '6-10')).toBe(10);
  expect(pointsFor('6-10', '0-5')).toBe(3);
  expect(pointsFor('6-10', '11+')).toBe(3);
  expect(pointsFor('11+', '0-5')).toBe(0);
});

it('keeps a result after reconnect and separates identical overs in different games', () => {
  const pick: SavedPick = { id: 'one', cycle: 1, innings: 2, over: 3, bucket: '6-10' };
  const another = { ...pick, id: 'two', cycle: 2 };
  const score = { cycle: 2, innings: 2, over: 3, runs: 12, bucket: '11+' } as const;
  const saved = scorePicks([pick, another], [score]);
  expect(saved).toEqual([pick, { ...another, result: score }]);
  expect(scorePicks(saved, [])).toBe(saved);
  expect(scorePicks(saved, [score])).toBe(saved);
});
