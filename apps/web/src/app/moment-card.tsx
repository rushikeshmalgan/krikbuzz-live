'use client';

import { useEffect, useState } from 'react';
import { CloseIcon } from './icons';
import type { Ball, Match } from './match';
import { MOMENT_CARD_MS, momentCard, type MomentCard } from './moments';

// The card for the latest moment (moments.ts), for MOMENT_CARD_MS or until dismissed. The page
// calls this on every tab, so a moment seen while on Predict still shows on Live for the rest of
// its time. The first balls a page loads never make a card: `seen` starts as the empty list.
export function useMomentCard(match: Match | null, balls: Ball[]) {
  const [seen, setSeen] = useState(balls);
  const [card, setCard] = useState<MomentCard | null>(null);
  // React's pattern for "information from previous renders": set state while rendering.
  if (seen !== balls) {
    setSeen(balls);
    const next = match ? momentCard(match, seen, balls) : null;
    if (next) setCard(next);
  }
  useEffect(() => {
    if (!card) return;
    const timer = setTimeout(() => setCard(null), MOMENT_CARD_MS);
    return () => clearTimeout(timer);
  }, [card]);
  return { card, dismiss: () => setCard(null) };
}

// Over the live view, just above the tab bar (and above a banner when one shows): it covers
// commentary only, never a control, and takes no clicks outside itself. The text is a polite
// live region that stays in the page while empty, so a new card is announced; the close button
// sits outside it, so it is not read out with the card.
export function MomentCardView({
  card,
  onDismiss,
}: {
  card: MomentCard | null;
  onDismiss: () => void;
}) {
  const [head, ...rest] = card ? card.text.split(' · ') : [];
  return (
    <div className="moment-card" data-kind={card?.kind} data-open={card ? true : undefined}>
      <p aria-live="polite" aria-atomic="true">
        {card && (
          <>
            <span className="moment-head">{head}</span>
            {rest.map((part) => (
              <span key={part}> · {part}</span>
            ))}
          </>
        )}
      </p>
      {card && (
        <button type="button" className="moment-close" aria-label="Dismiss" onClick={onDismiss}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
