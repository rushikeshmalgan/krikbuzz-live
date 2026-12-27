import { expect, it } from 'vitest';
import type { Ball, Match } from './match';
import { scorePicks, voidPicks, type SavedPick } from './pick-history';
import {
  bucketFor,
  lockedMessage,
  nextOver,
  ownRankNote,
  pointsFor,
  scoredOvers,
  skipLocked,
} from './predictions';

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

it('moves past an over the server reported locked, before the feed shows its first ball', () => {
  const over3 = { cycle: 1, innings: 1, over: 3 } as const;
  expect(skipLocked(over3, over3)).toEqual({ cycle: 1, innings: 1, over: 4 });
  expect(skipLocked(over3, undefined)).toBe(over3);
  // The feed has caught up and offers a later over itself.
  expect(skipLocked({ ...over3, over: 4 }, over3)).toEqual({ ...over3, over: 4 });
  // A different game's over with the same numbers is not the locked one.
  expect(skipLocked({ ...over3, cycle: 2 }, over3)).toEqual({ ...over3, cycle: 2 });
  expect(skipLocked({ ...over3, over: 5 }, { ...over3, over: 5 })).toEqual({
    cycle: 1,
    innings: 2,
    over: 1,
  });
  expect(
    skipLocked({ cycle: 1, innings: 2, over: 5 }, { cycle: 1, innings: 2, over: 5 }),
  ).toBeNull();
  expect(skipLocked(null, over3)).toBeNull();
});

it('marks a pick void once its innings has ended without bowling its over, and keeps it', () => {
  const ball = (over: number, ballInOver: number, score: Partial<Ball['score']> = {}): Ball => ({
    ...wide,
    seq: over * 10 + ballInOver,
    over,
    ballInOver,
    legal: true,
    extraType: null,
    score: { ...wide.score, ...score },
  });
  const pick = (innings: 1 | 2, over: number): SavedPick => ({
    id: `${innings}-${over}`,
    cycle: 1,
    innings,
    over,
    bucket: '0-5',
  });
  const picks = [pick(1, 3), pick(1, 4), pick(2, 1), { ...pick(1, 5), cycle: 2 }];

  // Innings 1 is still going: nothing is void yet, and the same array comes back.
  const playing = [ball(1, 6), ball(2, 6), ball(3, 2)];
  expect(voidPicks(picks, playing)).toBe(picks);

  // All out in over 3: over 4 of innings 1 will never be bowled. Over 3 was bowled (its score
  // comes with over_scored), innings 2 is still to come, and another game is left alone.
  const allOut = [...playing, ball(3, 3, { wickets: 10 })];
  const marked = voidPicks(picks, allOut);
  expect(marked.map((item) => Boolean(item.void))).toEqual([false, true, false, false]);
  expect(voidPicks(marked, allOut)).toBe(marked);

  // The chase is won in over 1 of innings 2: its over 2 is void.
  const chase = [
    ball(1, 6, { runs: 4 }),
    { ...ball(1, 1, { runs: 5 }), seq: 100, innings: 2 } satisfies Ball,
  ];
  expect(voidPicks([pick(2, 2)], chase)[0]?.void).toBe(true);
  expect(voidPicks([], [])).toEqual([]);
});

it('names the over the panel offers after a 409 OVER_LOCKED, the final over of the game included', () => {
  expect(lockedMessage({ cycle: 3, innings: 1, over: 2 })).toBe('Over 2 started. Pick over 3.');
  expect(lockedMessage({ cycle: 3, innings: 1, over: 5 })).toBe(
    'Over 5 started. Pick over 1 of the 2nd innings.',
  );
  expect(lockedMessage({ cycle: 3, innings: 2, over: 4 })).toBe('Over 4 started. Pick over 5.');
  expect(lockedMessage({ cycle: 3, innings: 2, over: 5 })).toBe(
    'Over 5 started. That was the last over of this game: picks reopen next match.',
  );
});

it('tells a signed-in fan the board does not list them yet, and says nothing otherwise', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ userId: `u${i}` }));
  expect(ownRankNote(rows(3), 'me')).toBe('You: not ranked yet');
  expect(ownRankNote(rows(50), 'me')).toBe('You: not in the top 50 yet');
  expect(ownRankNote([...rows(2), { userId: 'me' }], 'me')).toBeNull();
  expect(ownRankNote(rows(3), undefined)).toBeNull();
  expect(ownRankNote([], 'me')).toBeNull();
});

it('buckets runs as the server does: 5 and 10 are the edges', () => {
  expect([0, 5, 6, 10, 11, 24].map(bucketFor)).toEqual([
    '0-5',
    '0-5',
    '6-10',
    '6-10',
    '11+',
    '11+',
  ]);
});

it('works out ended overs from their balls, extras included, and leaves the rest out', () => {
  let seq = 0;
  const ball = (
    innings: 1 | 2,
    over: number,
    ballInOver: number,
    extra: Partial<Ball> = {},
  ): Ball => ({
    ...wide,
    seq: ++seq,
    innings,
    over,
    ballInOver,
    legal: true,
    runs: 1,
    extras: 0,
    extraType: null,
    ...extra,
  });
  const overOne = [
    ball(1, 1, 0, { legal: false, runs: 0, extras: 1, extraType: 'wide' }),
    ...[1, 2, 3, 4, 5, 6].map((n) => ball(1, 1, n, { runs: n === 6 ? 4 : 1 })),
  ];
  // Over 1: 1 wide + 5 singles + a four = 10. Over 2 is still being bowled.
  const playing = [...overOne, ball(1, 2, 1), ball(1, 2, 2)];
  expect(scoredOvers(playing)).toEqual([
    { cycle: 1, innings: 1, over: 1, runs: 10, bucket: '6-10' },
  ]);

  // All out on the third ball of over 2: the part bowled is the over, as on the server.
  const allOut = [
    ...playing,
    ball(1, 2, 3, { wicket: true, runs: 0, score: { ...wide.score, wickets: 10 } }),
  ];
  expect(scoredOvers(allOut).map(({ over, runs }) => [over, runs])).toEqual([
    [1, 10],
    [2, 2],
  ]);
  // The same over ends once innings 2 has started, too.
  expect(
    scoredOvers([...playing, ball(2, 1, 1)]).map(({ innings, over }) => [innings, over]),
  ).toEqual([
    [1, 1],
    [1, 2],
  ]);

  // A list that starts mid-over cannot sum that over; only whole overs are scored.
  expect(scoredOvers(overOne.slice(3))).toEqual([]);
  // Only the current game: the balls of an earlier one are ignored.
  expect(scoredOvers([...overOne, { ...ball(1, 1, 1), cycle: 2 }])).toEqual([]);
  expect(scoredOvers([])).toEqual([]);
});
