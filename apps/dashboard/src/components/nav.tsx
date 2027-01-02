import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { usePhone } from '../media';
import { useGlide, walkKeys } from './glide';
import { Icon } from './icons';
import { BrandIcon } from './logos';
import { useEdgeFade } from './ui';
import type { GrowPlace } from '../pages/grow/nav';

/** One place to go: a screen, or one of Grow's tabs. */
export interface Place {
  key: string;
  label: string;
  /** what is there, in a few plain words. Shown in the sheet under the top words. */
  line?: string;
  icon: string;
  brand?: GrowPlace['brand'];
  active: boolean;
  go: () => void;
  /** the first place of a named bunch carries the bunch's name */
  bunch?: { title: string; icon: string };
  locked?: true;
}

export const PlaceLock = ({ className = '' }: { className?: string }) => (
  <span className={`inline-flex shrink-0 text-faint ${className}`} title="Part of Builder">
    <Icon name="lock" size={14} />
    <span className="sr-only">, part of Builder</span>
  </span>
);

export function goTo(p: Place) {
  p.go();
  if (window.scrollY > 0) window.scrollTo({ top: 0 });
}

export function PlaceIcon({ p, size }: { p: Place; size: number }) {
  return p.brand ? <BrandIcon name={p.brand} size={size - 1} /> : <Icon name={p.icon} size={size} />;
}

/**
 * A page's own buttons. On big screens they sit at the right end of the row of places, next to the dates; on
 * phones, where that row isn't there, at the top of the page.
 */
export function PageTools({ children }: { children: ReactNode }) {
  const wide = !usePhone();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(wide ? document.getElementById('page-tools') : null), [wide]);
  if (wide) return slot && createPortal(children, slot);
  return <div className="flex items-center justify-end gap-1">{children}</div>;
}

// the row under the top words

/**
 * The places inside the section you're in, as one row of words at the top left of every screen. Always the
 * same spot, so the hand learns it. A section with many places (Grow) shows its bunches, and the one you're
 * in unfolds in line.
 */
export function PlaceRow({
  label,
  groups,
  className = '',
  pictures = false,
}: {
  label: string;
  groups: Place[][];
  className?: string;
  pictures?: boolean;
}) {
  const strip = useEdgeFade<HTMLElement>();
  const glide = useGlide<HTMLElement>();
  const bunched = groups.some((g) => g[0]?.bunch);
  const here = groups.flat().find((p) => p.active)?.key;
  // A narrow window: the place you're on is never cut off at the edge.
  useEffect(() => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    const a = on.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (a.left < b.left + 24 || a.right > b.right - 24)
      el.scrollBy({ left: a.left - b.left - (b.width - a.width) / 2 });
  }, [here, strip]);
  const both = useCallback(
    (el: HTMLElement | null) => {
      strip.current = el;
      if (!bunched) glide(el);
    },
    [strip, glide, bunched],
  );
  return (
    <nav
      ref={both}
      className={`place-row edge-fade no-scrollbar ${bunched ? '' : 'glide'} ${className}`}
      aria-label={label}
      onKeyDown={(e) => walkKeys(e, '.place-word')}
    >
      {bunched
        ? groups.map((g) =>
            g[0]?.bunch ? (
              <Bunch key={g[0].bunch.title} places={g} />
            ) : (
              g.map((p) => <PlaceWord key={p.key} p={p} alone />)
            ),
          )
        : groups.flat().map((p) => <PlaceWord key={p.key} p={p} picture={pictures} />)}
    </nav>
  );
}

/** A named bunch: one word until you're in it, then the word and its places side by side on one soft tray. */
function Bunch({ places }: { places: Place[] }) {
  const open = places.some((p) => p.active);
  const glide = useGlide<HTMLDivElement>();
  const b = places[0]!.bunch!;
  return (
    <div className="place-bunch" data-open={open}>
      <button
        type="button"
        className="place-word place-title"
        aria-expanded={open}
        onClick={() => !open && goTo(places[0]!)}
      >
        {b.title}
        <Icon name="chevronRight" size={14} className="place-more" />
      </button>
      <div className="place-unfold" inert={!open}>
        <div>
          <div ref={glide} className="glide place-inner">
            {places.map((p) => (
              <PlaceWord key={p.key} p={p} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function PlaceWord({ p, alone = false, picture = false }: { p: Place; alone?: boolean; picture?: boolean }) {
  if (picture)
    return (
      <button
        type="button"
        onClick={() => goTo(p)}
        aria-current={p.active ? 'page' : undefined}
        aria-label={p.label}
        data-name={p.active ? undefined : p.label}
        className="place-word place-picture"
      >
        <PlaceIcon p={p} size={19} />
        {p.active && <span>{p.label}</span>}
      </button>
    );
  return (
    <button
      type="button"
      onClick={() => goTo(p)}
      aria-current={p.active ? 'page' : undefined}
      className={`place-word ${alone ? 'place-alone' : ''}`}
    >
      <Bold>{p.label}</Bold>
      {p.locked && <PlaceLock className="ml-1.5" />}
    </button>
  );
}

/** A word that keeps the room of its bold self, so nothing beside it moves when it becomes the chosen one. */
export function Bold({ children }: { children: string }) {
  return (
    <span className="nav-label" data-label={children}>
      {children}
    </span>
  );
}

// the sheet under the top words

const OPEN_AFTER = 320;
const MOVE_AFTER = 70;
const CLOSE_AFTER = 260;

/**
 * Pause on a word at the top and a small sheet opens under it with every place inside, each in a few plain
 * words. One sheet for all the words: it glides and changes shape from one to the next, so it reads as the
 * same thing. A press on the word still goes straight there. Mouse and keyboard only (Down opens it); on a
 * touch screen a tap just goes.
 */
export function useNavSheet(menus: Array<{ label: string; groups: Place[][] }>) {
  const [open, setOpen] = useState<string | null>(null);
  // What was last shown stays in it while it fades away.
  const [shown, setShown] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const quiet = useRef<string | null>(null);
  const words = useRef(new Map<string, HTMLElement>());
  const panel = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);
  const was = useRef(false);
  const has = (label: string) => (menus.find((m) => m.label === label)?.groups.flat().length ?? 0) > 1;

  const later = (ms: number, to: string | null) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => show(to), ms);
  };
  const show = (label: string | null) => {
    clearTimeout(timer.current);
    if (label) setShown(label);
    setOpen(label);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Where the sheet goes and how big it is, worked out before it is painted.
  useLayoutEffect(() => {
    const el = panel.current;
    const word = open ? words.current.get(open) : undefined;
    if (!open) was.current = false;
    if (!el || !word || !open) return;
    // Already open: it glides to the next word. Opening: it simply appears where it belongs.
    el.dataset.glide = was.current ? 'on' : '';
    was.current = true;
    const page = el.querySelector<HTMLElement>(`[data-menu="${open}"]`);
    const room = el.offsetParent as HTMLElement | null;
    if (!page || !room) return;
    const w = page.offsetWidth;
    const base = room.getBoundingClientRect();
    const at = word.getBoundingClientRect();
    const x = Math.round(
      Math.max(
        12 - base.left,
        Math.min(at.left - base.left + at.width / 2 - w / 2, window.innerWidth - base.left - w - 12),
      ),
    );
    el.style.setProperty('--sx', `${x}px`);
    el.style.setProperty('--sw', `${w}px`);
    el.style.setProperty('--sh', `${page.offsetHeight}px`);
    el.style.setProperty('--so', `${Math.round(at.left - base.left + at.width / 2 - x)}px`);
    if (focusFirst.current) {
      focusFirst.current = false;
      page.querySelector<HTMLElement>('button')?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inside = panel.current?.contains(document.activeElement);
      show(null);
      if (inside) words.current.get(open)?.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const word = (label: string) => ({
    ref: (el: HTMLElement | null) => {
      if (el) words.current.set(label, el);
      else words.current.delete(label);
    },
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || quiet.current === label) return;
      if (has(label)) later(open ? MOVE_AFTER : OPEN_AFTER, label);
      else if (open) later(MOVE_AFTER, null);
    },
    onPointerLeave: () => {
      quiet.current = null;
      if (open) later(CLOSE_AFTER, null);
      else clearTimeout(timer.current);
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' || !has(label)) return;
      e.preventDefault();
      focusFirst.current = true;
      show(label);
    },
  });
  /** A press on a word or a place: you're going there, so the sheet steps aside. */
  const gone = (label?: string) => {
    quiet.current = label ?? null;
    show(null);
  };

  const walk = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const all = [...(panel.current?.querySelectorAll<HTMLElement>(`[data-menu="${open}"] button`) ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? all.length - 1
          : (i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
    all[to]?.focus();
  };

  const order = menus.findIndex((m) => m.label === shown);
  const sheet: ReactNode = shown && (
    <div
      ref={panel}
      className="nav-sheet"
      data-open={Boolean(open)}
      inert={!open}
      onPointerEnter={() => clearTimeout(timer.current)}
      onPointerLeave={() => later(CLOSE_AFTER, null)}
      onKeyDown={walk}
      onBlur={(e) => open && !e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget && show(null)}
    >
      <div className="nav-sheet-box">
        {menus.map((m, i) =>
          m.groups.flat().length > 1 ? (
            <div
              key={m.label}
              data-menu={m.label}
              data-side={i === order ? 'here' : i < order ? 'left' : 'right'}
              inert={i !== order}
              className="nav-page"
            >
              <SheetPage groups={m.groups} onGo={() => gone()} />
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
  return { word, gone, sheet, open };
}

function SheetPage({ groups, onGo }: { groups: Place[][]; onGo: () => void }) {
  const lead = groups.filter((g) => !g[0]?.bunch).flat();
  const bunches = groups.filter((g) => g[0]?.bunch);
  const row = (p: Place) => (
    <button
      key={p.key}
      type="button"
      className="sheet-row"
      aria-current={p.active ? 'page' : undefined}
      onClick={() => {
        goTo(p);
        onGo();
      }}
    >
      <span className="sheet-ico">
        <PlaceIcon p={p} size={18} />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-[16px] font-semibold leading-tight tracking-[-0.01em]">
          {p.label}
          {p.locked && <PlaceLock />}
        </span>
        {p.line && (
          <span className="mt-0.5 block whitespace-nowrap text-[15px] leading-tight text-muted">{p.line}</span>
        )}
      </span>
    </button>
  );
  if (!bunches.length) return <div className="w-[320px] p-2">{lead.map(row)}</div>;
  return (
    <div className="w-[840px] p-2">
      {lead.map(row)}
      <div className="mt-1 grid grid-cols-3 gap-1">
        {bunches.map((g) => (
          <div key={g[0]!.bunch!.title}>
            <div className="px-3 pb-1.5 pt-2.5 text-[15px] font-medium text-muted">{g[0]!.bunch!.title}</div>
            {g.map(row)}
          </div>
        ))}
      </div>
    </div>
  );
}
