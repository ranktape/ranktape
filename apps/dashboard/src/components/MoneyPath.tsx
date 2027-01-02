import type { CSSProperties } from 'react';
import { CONTINUED, FOUND_EVENTS } from '@ranktape/shared/src/found';
import type { Checklist } from '../api';

const STOPS = ['Came', 'Signed up', 'Checkout', 'Paid'] as const;

/** Which of the four RankTape has already seen happen on this site. */
export function pathDone(c: Pick<Checklist, 'tracking' | 'paid' | 'found'> | null | undefined): boolean[] {
  const saw = (is: (name: string) => boolean) => (c?.found ?? []).some((f) => is(f.name));
  return [
    Boolean(c?.tracking),
    saw((n) => n === FOUND_EVENTS.signup || n.startsWith(CONTINUED)),
    saw((n) => n === FOUND_EVENTS.checkout),
    Boolean(c?.paid),
  ];
}

/**
 * One visitor's way to a payment, which nobody has to set up: each stop fills the first time it happens on
 * the site. While all four are empty a dot walks the way once in a while, so it is clear what is being waited
 * for.
 */
export function MoneyPath({ done, className = '' }: { done: boolean[]; className?: string }) {
  const last = done.lastIndexOf(true);
  return (
    <div
      className={`mp ${className}`}
      role="img"
      aria-label={STOPS.map((s, i) => `${s}: ${done[i] ? 'seen' : 'not yet'}`).join(', ')}
    >
      <div className="mp-track" aria-hidden>
        <i className="mp-way" style={{ '--to': last < 0 ? 0 : last / (STOPS.length - 1) } as CSSProperties} />
        {last < 0 && (
          <i className="mp-walk">
            <b />
          </i>
        )}
      </div>
      {STOPS.map((s, i) => (
        <span key={s} className={`mp-stop ${done[i] ? 'is-done' : ''}`} aria-hidden>
          <i />
          {s}
        </span>
      ))}
    </div>
  );
}
