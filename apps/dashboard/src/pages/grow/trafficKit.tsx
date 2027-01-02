import { useCallback, useState, type RefCallback } from 'react';
import { Icon } from '../../components/icons';
import { pageName } from './pageName';

/** The few pieces every part of Traffic shares, so the sizes stay the same everywhere. */

/** The room a card leaves for a drawing on a phone: its own edge and the page's, both sides. */
const EDGES = 64;

/**
 * How wide an element is, from the moment it is there: also when its page first shows something else while it
 * loads. The first guess is never wider than the screen, or a phone's page is too wide until the measure
 * arrives, and jumps.
 */
export function useWidth<T extends HTMLElement>(start = 900): [RefCallback<T>, number] {
  const [w, setW] = useState(() => Math.min(start, window.innerWidth - EDGES));
  const ref = useCallback((el: T | null) => {
    if (!el) return;
    setW(el.clientWidth);
    const o = new ResizeObserver(() => el.clientWidth && setW(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, w];
}

export { pageName } from './pageName';

export function PagePath({ page, className = '' }: { page: string; className?: string }) {
  return (
    <span className={`truncate ${className}`} title={page}>
      {pageName(page)}
    </span>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <Icon
      name="chevronDown"
      size={18}
      className={`shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
    />
  );
}

export const plainSource = (s: string | null | undefined): string =>
  (s ?? '').replace(/^Google's Web tab, via .*$/, 'Google').replace(/, via .*$/, '');

/** The same key as under every list of the app (ui.tsx, Short), for lists that keep their own state. */
export function ShowAll({ n, onClick }: { n: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press mx-auto mt-2 flex h-10 items-center gap-1.5 rounded-full px-4 text-[15px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
    >
      See all {n}
      <Icon name="chevronDown" size={14} />
    </button>
  );
}

/** On a server of one's own that reads no maps of the web. */
export const MAPS_OFF = {
  title: 'Off on this server',
  says: 'This needs public maps of the web: gigabytes to read. WEB_MAPS=1 in the .env file turns them on.',
};

/** Sizes for buttons on this page: larger than the rest of the app, because the page has so few of them. */
export const BTN = '!h-11 !px-5 !text-[17px]';
export const BTN_QUIET =
  'press inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[17px] font-medium text-muted hover:bg-hover hover:text-ink';
export const BTN_SOFT = 'press inline-flex h-11 items-center gap-2 rounded-xl bg-hover px-5 text-[17px] font-medium';
export const BTN_ICON =
  'press grid h-11 w-11 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink';
