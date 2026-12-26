import { expect, it } from 'vitest';
import type { Ball, Match } from './match';
import { MOMENT_CARD_MS, momentCard } from './moments';

const match: Match = {
  id: 'demo',
  cycle: 1,
  teamA: 'India',
  teamB: 'Australia',
  status: 'live',
  lastSeq: 60,
};

function ball(
  seq: number,
  innings: 1 | 2,
  over: number,
  ballInOver: number,
  runs: number,
  wickets: number,
): Ball {
  return {
    seq,
    cycle: 1,
    innings,
    over,
    ballInOver,
    legal: true,
    runs: 1,
    extras: 0,
    extraType: null,
    wicket: false,
    batter: 'A',
    bowler: 'B',
    score: { runs, wickets, overs: `${over - 1}.${ballInOver}`, runRate: 6 },
    commentary: null,
    commentarySource: 'template',
  };
}

// Innings 1's last ball: India 58/3 after 5 overs, so Australia need 59.
const firstInnings = ball(30, 1, 5, 6, 58, 3);

it('innings 1 ends: the score and the chase, for about 10 s', () => {
  const before = [ball(29, 1, 5, 5, 55, 3)];
  expect(momentCard(match, before, [...before, firstInnings])).toEqual({
    kind: 'innings',
    text: 'Innings over · India 58/3 · Australia need 59 off 30',
  });
  expect(MOMENT_CARD_MS).toBe(10_000);
});

it('innings 1 ends all out before its last over', () => {
  const before = [ball(20, 1, 4, 2, 40, 9)];
  const out = { ...ball(21, 1, 4, 3, 41, 10), wicket: true };
  expect(momentCard(match, before, [...before, out])?.text).toBe(
    'Innings over · India all out for 41 · Australia need 42 off 30',
  );
});

it('the match ends: won by runs', () => {
  const before = [firstInnings, ball(59, 2, 5, 5, 45, 7)];
  expect(momentCard(match, before, [...before, ball(60, 2, 5, 6, 46, 7)])).toEqual({
    kind: 'result',
    text: 'India won by 12 runs · next match starting',
  });
});

it('the match ends: won by wickets, as soon as the chase is won', () => {
  const before = [firstInnings, ball(50, 2, 4, 1, 57, 4)];
  expect(momentCard(match, before, [...before, ball(51, 2, 4, 2, 59, 4)])?.text).toBe(
    'Australia won by 6 wickets · next match starting',
  );
});

it('the match ends: a tie', () => {
  const before = [firstInnings, ball(59, 2, 5, 5, 57, 6)];
  expect(momentCard(match, before, [...before, ball(60, 2, 5, 6, 58, 6)])?.text).toBe(
    'Match tied · next match starting',
  );
});

it('no card on a fresh page load, in mid-innings or just after an innings ended', () => {
  expect(momentCard(match, [], [firstInnings, ball(45, 2, 3, 3, 30, 2)])).toBeNull();
  expect(momentCard(match, [], [ball(29, 1, 5, 5, 55, 3), firstInnings])).toBeNull();
});

it('no card for an ordinary ball, a repeat of the same balls, or the ball after the card', () => {
  const before = [ball(10, 1, 2, 3, 15, 1)];
  expect(momentCard(match, before, [...before, ball(11, 1, 2, 4, 16, 1)])).toBeNull();
  // A commentary line replaces a ball: a new list, but no new ball.
  const ended = [ball(29, 1, 5, 5, 55, 3), firstInnings];
  expect(momentCard(match, ended, ended.slice())).toBeNull();
  expect(momentCard(match, ended, [...ended, ball(31, 2, 1, 1, 1, 0)])).toBeNull();
});

it('no result card when innings 1 of that game is not loaded', () => {
  const before = [ball(59, 2, 5, 5, 45, 7)];
  expect(momentCard(match, before, [...before, ball(60, 2, 5, 6, 46, 7)])).toBeNull();
});
