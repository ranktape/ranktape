import { Fragment, useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react';
import { usePhone } from '../media';
import { Icon } from './icons';

/**
 * A long screen on a phone is a few short ones beside each other: press a picture or swipe to go to the next.
 * The one you are on says its name. On a computer nothing changes: every part stands under the one before it.
 *
 * All the parts are there, the ones out of sight hidden, so whatever points at something inside one (the
 * guide's ring, a link to a card) asks for it with `showPane` first. Which one was open is kept while the app
 * is open.
 */
export interface PaneDef {
  key: string;
  label: string;
  icon: string;
  body: ReactNode;
}
/**
 * How much of a phone's screen the pictures over a pane take, with the gap under them: for what keeps room
 * while it loads.
 */
export const PANE_KEYS = 56;
const open = new Map<string, string>();
const ASKED = 'rt:pane';

/**
 * Brings the part of the screen an element stands in to the front, when it isn't there already. True when
 * something moved.
 */
export function showPane(el: Element | null | undefined): boolean {
  const pane = el?.closest<HTMLElement>('[data-pane][hidden]');
  if (!pane) return false;
  pane.dispatchEvent(new CustomEvent(ASKED, { bubbles: true, detail: pane.dataset.pane }));
  return true;
}

/**
 * Opens one part of a screen by its name: pressing a platform opens its links. Nothing to do on a computer,
 * where all of them show.
 */
export function openPane(id: string, key: string) {
  document
    .querySelector(`#${CSS.escape(`${id}-${key}-pane`)}`)
    ?.dispatchEvent(new CustomEvent(ASKED, { bubbles: true, detail: key }));
}

/** What moves sideways by itself keeps its swipe: a strip of cards, a wide table, the Earth, a slider. */
function movesItself(from: EventTarget, root: HTMLElement): boolean {
  for (let el = from as HTMLElement | null; el && el !== root; el = el.parentElement) {
    if (el.matches('canvas, input, textarea, select, [data-noswipe], .rt-globe')) return true;
    if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

export function Panes({
  id,
  panes,
  className = 'space-y-4',
}: {
  id: string;
  panes: Array<PaneDef | false | null | undefined>;
  className?: string;
}) {
  const phone = usePhone();
  const all = panes.filter((p): p is PaneDef => Boolean(p));
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number } | null>(null);
  const [asked, setAsked] = useState(() => open.get(id));
  const [side, setSide] = useState<'left' | 'right'>();
  const at = Math.max(
    0,
    all.findIndex((p) => p.key === asked),
  );
  const go = (i: number) => {
    const next = all[i];
    if (!next || i === at) return;
    setSide(i > at ? 'right' : 'left');
    open.set(id, next.key);
    setAsked(next.key);
    // From far down one part to the top of the next, as if it had always been there.
    const top = box.current ? box.current.getBoundingClientRect().top + window.scrollY - 60 : 0;
    if (window.scrollY > top) window.scrollTo({ top, behavior: 'instant' });
  };
  const latest = useRef(go);
  latest.current = go;
  const keys = all.map((p) => p.key).join();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const on = (e: Event) => latest.current(keys.split(',').indexOf((e as CustomEvent<string>).detail));
    el.addEventListener(ASKED, on);
    return () => el.removeEventListener(ASKED, on);
  }, [keys, phone]);

  if (!phone || all.length < 2)
    return (
      <>
        {all.map((p) => (
          <Fragment key={p.key}>{p.body}</Fragment>
        ))}
      </>
    );
  const swipe = {
    onTouchStart: (e: TouchEvent<HTMLDivElement>) => {
      const t = e.touches[0]!;
      from.current =
        e.touches.length === 1 && !movesItself(e.target, e.currentTarget) ? { x: t.clientX, y: t.clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const a = from.current;
      from.current = null;
      const t = e.changedTouches[0];
      if (!a || !t) return;
      const [dx, dy] = [t.clientX - a.x, t.clientY - a.y];
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.8) go(at + (dx < 0 ? 1 : -1));
    },
  };
  return (
    <div ref={box} className="panes" {...swipe}>
      <div className="pane-keys" role="tablist" aria-label="Parts of this screen">
        {all.map((p, i) => (
          <button
            key={p.key}
            type="button"
            role="tab"
            id={`${id}-${p.key}-tab`}
            aria-controls={`${id}-${p.key}-pane`}
            aria-selected={i === at}
            aria-label={p.label}
            onClick={() => go(i)}
            className="pane-key press"
          >
            <Icon name={p.icon} size={19} strokeWidth={i === at ? 2.2 : 1.8} />
            {i === at && <span>{p.label}</span>}
          </button>
        ))}
      </div>
      {all.map((p, i) => (
        <div
          key={p.key}
          id={`${id}-${p.key}-pane`}
          role="tabpanel"
          aria-labelledby={`${id}-${p.key}-tab`}
          data-pane={p.key}
          data-from={i === at ? side : undefined}
          hidden={i !== at}
          className={`pane ${className}`}
        >
          {p.body}
        </div>
      ))}
    </div>
  );
}
