import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useGlide } from './glide';
import { Icon } from './icons';

/**
 * On a phone, cards that would stand one under the other lie beside each other: swipe to the next, or press
 * its picture. They are as tall as each other, so nothing under them moves. A card nobody has come to yet has
 * asked the server for nothing (onscreen.ts: it isn't on the screen). Which one was in front is kept while
 * the app is open.
 */
interface DeckCard {
  key: string;
  label: string;
  icon: string;
  card: ReactNode;
}
const front = new Map<string, string>();

export function Deck({ id, cards, tall }: { id: string; cards: DeckCard[]; tall?: number }) {
  const strip = useRef<HTMLDivElement>(null);
  const glide = useGlide<HTMLDivElement>();
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      cards.findIndex((c) => c.key === front.get(id)),
    ),
  );
  const step = () =>
    strip.current ? strip.current.clientWidth + Number.parseFloat(getComputedStyle(strip.current).columnGap || '0') : 1;
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The one that was in front is there at once, not after a slide past the others.
  useLayoutEffect(() => {
    if (at) strip.current?.scrollTo({ left: at * step(), behavior: 'instant' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const seen = (i: number) => {
    const next = Math.min(cards.length - 1, Math.max(0, i));
    if (next === at) return;
    front.set(id, cards[next]!.key);
    setAt(next);
  };
  if (cards.length === 1) return <>{cards[0]!.card}</>;
  return (
    <div className="deck" style={tall ? ({ '--deck': `${tall}px` } as CSSProperties) : undefined}>
      <div ref={glide} className="seg glide deck-keys" role="tablist" aria-label="Cards">
        {cards.map((c, i) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            id={`${id}-${c.key}-key`}
            aria-controls={`${id}-${c.key}`}
            aria-selected={i === at}
            aria-label={c.label}
            onClick={() => strip.current?.scrollTo({ left: i * step(), behavior: still() ? 'instant' : 'smooth' })}
          >
            <Icon name={c.icon} size={20} strokeWidth={i === at ? 2.2 : 1.8} />
          </button>
        ))}
      </div>
      <div
        ref={strip}
        className="deck-strip no-scrollbar"
        onScroll={(e) => seen(Math.round(e.currentTarget.scrollLeft / step()))}
      >
        {cards.map((c, i) => (
          <div
            key={c.key}
            id={`${id}-${c.key}`}
            role="tabpanel"
            aria-labelledby={`${id}-${c.key}-key`}
            className="deck-card"
            inert={i !== at}
          >
            {c.card}
          </div>
        ))}
      </div>
    </div>
  );
}
