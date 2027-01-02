import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { send } from '../api';
import { useApp } from '../context';
import { Button } from './ui';

/**
 * The short tour: only what nobody finds by looking. What stands on the screen in plain sight has no stop
 * here. Somebody whose first numbers have arrived is asked once, on a card they can see through. Each stop is
 * a light on the real button, a finger that shows the press, and about ten words; every one of them can be
 * left. Nothing is pressed for them and nothing is changed. It can be seen again from the account menu.
 */

interface Stop {
  /** where the light stands (data-tour="…") */
  at: string;
  /** inside it, what the finger presses; without it, the middle */
  on?: string;
  /** it has something on the second press too */
  twice?: boolean;
  say: string;
  more: string;
  /** only where every chart is shown */
  only?: 'pro';
}
const STOPS: Stop[] = [
  {
    at: 'numbers',
    on: '[data-tile][aria-pressed="false"]',
    twice: true,
    say: 'Press a number twice.',
    more: 'First its days, then what is behind it.',
  },
  // Simple has "Fix with AI" on the card itself, on a phone as a picture; in Pro it is inside.
  { at: 'to-ai', say: 'Your AI can fix it.', more: 'This hands it the job.' },
  { at: 'job', on: '.noted-row', only: 'pro', say: 'Open one of these.', more: 'It says why, and your AI can fix it.' },
  { at: 'places', say: 'Every other screen is here.', more: 'Sources, money, goals, alerts.' },
  { at: 'find', say: 'Search opens anything.', more: 'Any screen, any how-to.' },
  { at: 'you', say: 'More is behind your picture.', more: 'Simple or Pro, dark mode, this tour.' },
];

const seen = (name: string): HTMLElement | null => {
  for (const e of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden') return e;
  }
  return null;
};
/** There are numbers to press: a dashboard that waits for its first visitor, or for its answers, has none yet. */
const ready = () => /\d/.test(seen('numbers')?.textContent ?? '');
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Asked, or seen: kept in their account, so no other device asks again. */
const answered = (): void =>
  void send('PATCH', '/api/auth/me', { toured: true }).catch((e: Error) =>
    console.warn('[tour] could not be noted:', e.message),
  );

/** `ask`: this person was never asked. `again`: they pressed "Short tour" in their menu (a number that grows). */
export function Tour({ ask, again }: { ask: boolean; again: number }) {
  const [asking, setAsking] = useState(false);
  const [on, setOn] = useState(false);
  // The page first: its numbers arrive, and are looked at, before anything stands over them.
  useEffect(() => {
    if (!ask) return;
    let was = false;
    const t = setInterval(() => {
      if (was && ready()) (clearInterval(t), setAsking(true));
      was = ready();
    }, 1200);
    return () => clearInterval(t);
  }, [ask]);
  // From the menu they may come from any screen: the dashboard has a moment to be there. A website without a
  // visit has less to show.
  useEffect(() => {
    if (!again) return;
    setAsking(false);
    const from = Date.now();
    const t = setInterval(() => {
      if (ready() || Date.now() - from > 2000) (clearInterval(t), setOn(true));
    }, 150);
    return () => clearInterval(t);
  }, [again]);
  const answer = (yes: boolean) => {
    setAsking(false);
    setOn(yes);
    answered();
  };
  if (on) return <Walk onDone={() => setOn(false)} />;
  if (!asking || !ask) return null;
  return createPortal(
    <section className="tour-ask tour-glass" aria-label="A short tour" data-tour-ask>
      <h2>See what’s hidden?</h2>
      <p>15 seconds. Skip any time.</p>
      <div className="mt-4 flex gap-2">
        <Button variant="primary" onClick={() => answer(true)}>
          Show me
        </Button>
        <Button variant="ghost" onClick={() => answer(false)}>
          Skip
        </Button>
      </div>
    </section>,
    document.body,
  );
}

const PAD = 8;

function Walk({ onDone }: { onDone: () => void }) {
  const { pro } = useApp();
  // Only what is on this screen today: nobody is sent to an empty place, and what arrives late still gets its
  // turn.
  const here = (s: Stop) => (s.only !== 'pro' || pro) && seen(s.at) !== null;
  const [stop, setStop] = useState(() => STOPS.find(here));
  const hole = useRef<HTMLDivElement>(null);
  const tap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const walk = STOPS.filter((s) => s === stop || here(s));
  const at = stop ? walk.indexOf(stop) : -1;
  const last = at === walk.length - 1;
  const go = (by: 1 | -1) => {
    const i = STOPS.indexOf(stop!);
    const to = by === 1 ? STOPS.slice(i + 1).find(here) : STOPS.slice(0, i).reverse().find(here);
    if (to) setStop(to);
    else if (by === 1) onDone();
  };

  useEffect(() => {
    if (!stop) onDone();
  }, [stop, onDone]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  // The button that goes on has the focus, so Enter walks the whole tour; what had it gets it back.
  const before = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    card.current?.querySelector<HTMLElement>('[data-next]')?.focus({ preventScroll: true });
  }, [stop]);
  useEffect(() => () => before.current?.focus?.({ preventScroll: true }), []);

  // The light stands on the real button and stays on it: lists above it may still arrive, and the page may be
  // turned.
  useLayoutEffect(() => {
    if (!stop) return;
    const first = seen(stop.at);
    if (first) {
      const r = first.getBoundingClientRect();
      // What stands still while the page scrolls is in sight already.
      const stands = first.closest('.topbar, .tab-bar');
      if (!stands && (r.top < 90 || r.bottom > window.innerHeight - 190))
        first.scrollIntoView({ block: 'center', behavior: calm() ? 'instant' : 'smooth' });
    }
    let frame = 0;
    const draw = () => {
      const h = hole.current;
      const c = card.current;
      const e = seen(stop.at);
      if (h && c && e) {
        const r = e.getBoundingClientRect();
        const round = Math.min(
          (parseFloat(getComputedStyle(e).borderTopLeftRadius) || 10) + PAD,
          (r.height + PAD * 2) / 2,
        );
        h.style.transform = `translate(${r.left - PAD}px, ${r.top - PAD}px)`;
        h.style.width = `${r.width + PAD * 2}px`;
        h.style.height = `${r.height + PAD * 2}px`;
        h.style.borderRadius = `${round}px`;
        // On the button itself; on something wide, past its words, so the finger never stands on the number.
        const inside = stop.on ? e.querySelector(stop.on) : null;
        const p = (inside ?? e).getBoundingClientRect();
        if (tap.current)
          tap.current.style.transform = `translate(${p.left + p.width * (inside ? 0.6 : 0.5)}px, ${p.top + p.height / 2}px)`;
        const [vw, vh] = [document.documentElement.clientWidth, window.visualViewport?.height ?? window.innerHeight];
        const [w, t] = [c.offsetWidth, c.offsetHeight];
        const under = r.bottom + PAD + 14;
        const over = r.top - PAD - 14 - t;
        // Under it, over it, or (something taller than the screen) on it at the foot of the screen.
        const y = under + t <= vh - 12 ? under : over >= 12 ? over : vh - t - 16;
        const x = Math.max(12, Math.min(vw - w - 12, r.left + r.width / 2 - w / 2));
        c.style.transform = `translate(${x}px, ${y}px)`;
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [stop]);

  if (!stop) return null;
  return createPortal(
    <div className="tour" role="dialog" aria-modal aria-label="A short tour" data-tour-walk>
      <button type="button" className="tour-veil" tabIndex={-1} aria-hidden onClick={() => go(1)} />
      <div ref={hole} className="tour-hole" aria-hidden />
      <div ref={tap} className="tour-tap" aria-hidden>
        <i key={stop.at} data-twice={stop.twice || undefined} />
      </div>
      <div ref={card} className="tour-card tour-glass">
        <div key={stop.at} className="step-in" role="status" aria-live="polite">
          <h2>{stop.say}</h2>
          <p>{stop.more}</p>
        </div>
        <div className="mt-4 flex items-center justify-between gap-4">
          <span className="tour-steps" role="img" aria-label={`${at + 1} of ${walk.length}`}>
            {walk.map((s, i) => (
              <i key={s.at} data-on={i <= at || undefined} />
            ))}
          </span>
          <span className="flex items-center gap-1">
            {!last && (
              <Button variant="ghost" onClick={onDone}>
                Skip
              </Button>
            )}
            <Button variant="primary" onClick={() => go(1)} data-next>
              {last ? 'Done' : 'Next'}
            </Button>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
