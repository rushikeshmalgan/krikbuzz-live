import { useEffect, useState } from 'react';
import { inningsEnded, type Ball } from './match';
import { buckets, type Over, type PickResult, type ScoredOver } from './predictions';

// void: the over was never bowled (its innings ended first), so the pick earns nothing and is
// never scored.
export type SavedPick = PickResult & { result?: ScoredOver; void?: boolean };

export function overKey({ cycle, innings, over }: Over) {
  return `${cycle}-${innings}-${over}`;
}

// Keep the score once received, even when it leaves the socket event buffer.
export function scorePicks(picks: SavedPick[], scores: ScoredOver[]) {
  let updated = picks;
  picks.forEach((pick, index) => {
    if (pick.result) return;
    const result = scores.find((score) => overKey(score) === overKey(pick));
    if (!result) return;
    if (updated === picks) updated = picks.slice();
    updated[index] = { ...pick, result };
  });
  return updated;
}

// Marks a pick void once the current game's balls show its over can no longer be bowled. Kept on
// the pick, because the feed drops a game's balls when the next game starts.
export function voidPicks(picks: SavedPick[], balls: Ball[]) {
  const game = balls.at(-1)?.cycle;
  let updated = picks;
  picks.forEach((pick, index) => {
    if (pick.result || pick.void || pick.cycle !== game) return;
    if (!inningsEnded(balls, pick.innings)) return;
    if (balls.some((ball) => ball.innings === pick.innings && ball.over === pick.over)) return;
    if (updated === picks) updated = picks.slice();
    updated[index] = { ...pick, void: true };
  });
  return updated;
}

// The API only returns the new prediction on POST. Keep the last ten accepted
// picks per fan on this browser. Never assign a score from a different cycle.
function loadPicks(key: string): SavedPick[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '[]');
    return items.filter(
      (item: SavedPick) => typeof item?.id === 'string' && buckets.includes(item.bucket),
    );
  } catch {
    return [];
  }
}

export function usePickHistory(userId: string | undefined, scores: ScoredOver[], balls: Ball[]) {
  const key = userId ? `krikbuzz.picks.demo.${userId}` : '';
  const [history, setHistory] = useState<{ key: string; items: SavedPick[] }>();
  useEffect(() => {
    function restore() {
      setHistory({ key, items: key ? loadPicks(key) : [] });
    }
    restore();
  }, [key]);

  const picks = history?.key === key ? history.items : [];

  // A prediction response may arrive after the over has already been scored.
  const items = voidPicks(scorePicks(picks, scores), balls);
  if (items !== picks) setHistory({ key, items });

  useEffect(() => {
    if (!history?.key || !history.items.length) return;
    try {
      localStorage.setItem(history.key, JSON.stringify(history.items));
    } catch {
      // The current page still holds the picks if storage is blocked.
    }
  }, [history]);

  function remember(pick: PickResult) {
    setHistory((previous) => {
      if (previous?.key !== key) return previous;
      const items = previous.items.filter((item) => overKey(item) !== overKey(pick));
      return { key, items: [pick, ...items].slice(0, 10) };
    });
  }

  return { picks, remember };
}
