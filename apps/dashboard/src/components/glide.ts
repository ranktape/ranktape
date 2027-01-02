import { useCallback, useLayoutEffect, useRef } from 'react';

/** The one that is on, in any row of tabs or places. */
const ON = '[aria-current="page"], [aria-selected="true"], [aria-checked="true"]';

/** How the mark sits: a flat tile behind the chosen one, or a line under its word (the top bar). */
type GlideKind = 'tile' | 'line';

/** Where the mark goes, in the row's own coordinates (offsets, so a pressed, shrunken word never moves it). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The line under a word: 2px, this far above the bottom of its tab. */
const LINE = 2;
const LINE_GAP = 5;

/** Where the mark belongs for the chosen element `on` inside `row`. Pure geometry, so it can be tested. */
export function boxFor(
  on: { offsetLeft: number; offsetTop: number; offsetWidth: number; offsetHeight: number },
  kind: GlideKind,
  label?: { offsetLeft: number; offsetWidth: number } | null,
): Box {
  if (kind === 'line') {
    const word = label ?? { offsetLeft: 0, offsetWidth: on.offsetWidth };
    return {
      x: on.offsetLeft + word.offsetLeft,
      y: on.offsetTop + on.offsetHeight - LINE_GAP - LINE,
      w: word.offsetWidth,
      h: LINE,
    };
  }
  return { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
}

/**
 * The transform that puts a mark of size `to` where `seen` is on screen right now, so it can then move to
 * `to` with nothing but a transform (FLIP). `seen` is where the mark is drawn this moment, halfway through a
 * move included: a second press turns it around from there, it never jumps back to start over.
 */
export function inverted(seen: Box, to: Box): string {
  const sx = to.w ? seen.w / to.w : 1;
  const sy = to.h ? seen.h / to.h : 1;
  return `translate(${round(seen.x)}px, ${round(seen.y)}px) scale(${round(sx, 4)}, ${round(sy, 4)})`;
}
export const at = (b: Box): string => `translate(${round(b.x)}px, ${round(b.y)}px)`;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const same = (a: Box | null, b: Box) => !!a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const stillPlease = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * One mark that moves to the one you press: a flat tile behind it, or (the top bar) a line under its word.
 * Put the ref on the row and give the row the class `glide`. The mark is a real element at the end of the
 * row; it moves only by transform, so nothing on the page is laid out again while it moves, and a quick
 * second or third press turns it around from wherever it is. It is simply there when the row first appears,
 * and it never moves for someone who asked their device for less motion. The row gets `data-glide` once the
 * mark is placed (styles.css draws a plain background on the chosen one before that).
 */
export function useGlide<T extends HTMLElement>(kind: GlideKind = 'tile'): (el: T | null) => void {
  const row = useRef<T | null>(null);
  const watch = useRef<ResizeObserver | null>(null);
  const last = useRef<Box | null>(null);
  const place = useCallback(
    (instant = false) => {
      const el = row.current;
      if (!el) return;
      const on = el.querySelector<HTMLElement>(ON);
      let mark = el.querySelector<HTMLElement>(':scope > .glide-mark');
      if (!on || !on.offsetWidth) {
        el.removeAttribute('data-glide');
        last.current = null;
        return;
      }
      if (!mark) {
        mark = document.createElement('i');
        mark.className = 'glide-mark';
        mark.setAttribute('aria-hidden', 'true');
        el.appendChild(mark);
      }
      mark.dataset.kind = kind;
      const to = boxFor(on, kind, kind === 'line' ? on.querySelector<HTMLElement>('.nav-label') : null);
      if (same(last.current, to)) return;
      const from = last.current;
      last.current = to;
      mark.style.width = `${to.w}px`;
      mark.style.height = `${to.h}px`;
      if (!from || instant || !el.hasAttribute('data-glide') || stillPlease()) {
        mark.style.transition = 'none';
        mark.style.transform = at(to);
        el.setAttribute('data-glide', 'on');
        return;
      }
      // Where the mark is drawn this moment, in the row's coordinates.
      const now = mark.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const seen = {
        x: now.left - box.left - el.clientLeft + el.scrollLeft,
        y: now.top - box.top - el.clientTop + el.scrollTop,
        w: now.width,
        h: now.height,
      };
      mark.style.transition = 'none';
      mark.style.transform = inverted(seen, to);
      void mark.offsetWidth;
      mark.style.transition = '';
      mark.style.transform = at(to);
    },
    [kind],
  );
  // Every time the row is drawn again its chosen one may be another. Reading a few numbers is all it costs.
  useLayoutEffect(() => place());
  return useCallback(
    (el: T | null) => {
      row.current = el;
      watch.current?.disconnect();
      watch.current = null;
      last.current = null;
      if (!el) return;
      // A row that changes size (a font arriving, a window resized) puts the mark right at once, without a
      // move.
      watch.current = new ResizeObserver(() => place(true));
      watch.current.observe(el);
      place(true);
    },
    [place],
  );
}

/**
 * Arrow keys walk along a row of tabs or places (Home and End to its ends), the way they do in any app's tab
 * bar. Focus moves; Enter or Space goes there. `vertical`: up and down instead.
 */
export function walkKeys(
  e: { key: string; currentTarget: HTMLElement; preventDefault: () => void },
  selector: string,
  vertical = false,
): void {
  const back = vertical ? 'ArrowUp' : 'ArrowLeft';
  const next = vertical ? 'ArrowDown' : 'ArrowRight';
  if (![back, next, 'Home', 'End'].includes(e.key)) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)].filter((b) => b.offsetWidth > 0);
  const i = all.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const to =
    e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === next ? 1 : -1) + all.length) % all.length;
  all[to]?.focus();
}
