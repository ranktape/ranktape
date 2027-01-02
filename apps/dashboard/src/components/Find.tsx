import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { FIRST_KEYS, findAnything, placeByKey, type Found, type Own } from '@ranktape/shared/src/find';
import { seek } from '@ranktape/shared/src/seek';
import { send, useData, type Row } from '../api';
import { useApp } from '../context';
import { compact } from '../format';
import { GROW_BUNCHES } from '../pages/grow/nav';
import type { Deploy } from '../pages/grow/types';
import { navigate, statsQuery, type Period, type View } from '../router';
import { setTheme } from '../theme';
import { Icon } from './icons';
import { BrandIcon, DimIcon, Flag, SiteIcon } from './logos';
import { VIEW_ICONS } from './viewIcons';

/**
 * The search bar: type it as you would say it, misspelt or half finished, and go there. What a line means is
 * worked out in this browser (packages/shared/src/find.ts), so an answer stands between two letters and
 * nothing typed leaves the computer. Only the owner's own pages, sources and countries are asked of the
 * server, once, when the first letter is typed.
 */

const RECENT = 'rt_find_recent';
const TRY = [
  'visitors from india',
  'did my last release help',
  'conect stripe',
  'where do people get stuck',
  'sales yesterday',
];

const growPlaces = GROW_BUNCHES.flatMap((b) => b.places);
/** What draws a place: its own picture in the menu, where it has one. */
const pictureOf = (f: Found): { icon: string; brand?: string } => {
  const grow =
    f.go.view === 'grow'
      ? growPlaces.find((p) => p.id === f.go.params?.tab)
      : growPlaces.find((p) => p.view === f.go.view && p.view !== 'grow');
  if (f.brand) return { icon: f.icon ?? 'search', brand: f.brand };
  if (grow && !f.go.guide) return { icon: grow.icon, brand: grow.brand };
  return { icon: (f.go.card ? f.icon : VIEW_ICONS[f.go.view as View]) ?? f.icon ?? 'search' };
};
function Picture({ f, size = 18 }: { f: Found; size?: number }) {
  if (f.kind === 'site') return <SiteIcon domain={f.label} size={size} />;
  if (f.flag) return <Flag code={f.flag} size={size + 2} />;
  if (f.kind === 'numbers' && f.brand) return <DimIcon dim="source" value={f.brand} size={size} />;
  const p = pictureOf(f);
  return p.brand ? <BrandIcon name={p.brand} size={size} /> : <Icon name={p.icon} size={size} />;
}

const recents = (): Found[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Found[];
    return Array.isArray(v) ? v.filter((f) => f?.key && f.label && f.go).slice(0, 3) : [];
  } catch {
    // Not ours, or cut short: it starts again.
    return [];
  }
};
const remember = (f: Found) => {
  try {
    localStorage.setItem(
      RECENT,
      JSON.stringify([{ ...f, count: undefined }, ...recents().filter((r) => r.key !== f.key)].slice(0, 3)),
    );
  } catch {}
};

/**
 * A card stands somewhere down the dashboard, and its tab may not have come yet: wait for it, open it, bring
 * it to the middle. The cards above it fill as they come near and push it, so it is held there for two
 * seconds, or until they scroll.
 */
async function toCard(tab: string): Promise<void> {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 60; i++) {
    const el = seek('press', tab);
    if (el && !el.closest('.topbar,.find')) {
      (el as HTMLElement).click();
      const card = el.closest('.card') ?? el;
      let theirs = false;
      const stop = () => (theirs = true);
      const moves = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
      card.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
      moves.forEach((m) => window.addEventListener(m, stop, { passive: true }));
      let last = window.scrollY;
      for (let k = 0; k < 10 && !theirs; k++) {
        await wait(200);
        const r = card.getBoundingClientRect();
        const off = Math.abs(r.top + r.height / 2 - window.innerHeight / 2);
        // Still gliding: let it land first.
        if (!theirs && window.scrollY === last && off > 90)
          card.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
        last = window.scrollY;
      }
      moves.forEach((m) => window.removeEventListener(m, stop));
      return;
    }
    await wait(80);
  }
}

export function goTo(f: Found): void {
  const { go } = f;
  remember(f);
  if (go.run === 'theme')
    return setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  if (go.run === 'help') return void window.open('/how', '_blank', 'noopener');
  if (go.run === 'logout') return void send('POST', '/api/auth/logout').finally(() => (window.location.href = '/'));
  navigate({
    view: go.view as View,
    ...(go.site ? { site: go.site } : {}),
    // What was chosen before (a country, a page) goes: the place opens as it is, or with what was asked for
    // now.
    filters: go.filters ?? {},
    ...(go.period ? { period: go.period as Period, from: undefined, to: undefined } : {}),
    // Without one, the ring of a guide that was open lets go (App.tsx).
    params: { ...go.params, guide: go.guide ?? '' },
  });
  if (go.card) void toCard(go.card);
}

export default function Find({ onClose }: { onClose: () => void }) {
  const { base, route, sites, site } = useApp();
  const [line, setLine] = useState('');
  const [at, setAt] = useState(0);
  const [hint, setHint] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typing = line.trim().length > 0;
  const [asked, setAsked] = useState(false);
  useEffect(() => void (typing && setAsked(true)), [typing]);
  const all = { ...route, filters: {} };
  const rows = (dim: string, limit: string) => (asked ? `${base}/breakdown?${statsQuery(all, { dim, limit })}` : null);
  const pages = useData<Row[]>(rows('page', '80')).data;
  const sources = useData<Row[]>(rows('source', '40')).data;
  const countries = useData<Row[]>(rows('country', '60')).data;
  const deploys = useData<Deploy[]>(asked ? `${base}/grow/deploys` : null).data;
  const own = useMemo<Own>(
    () => ({
      pages: pages ?? [],
      sources: sources ?? [],
      countries: countries ?? [],
      sites: sites.filter((s) => s.id !== site.id).map((s) => ({ domain: s.domain, name: s.name })),
      releases: Boolean(deploys?.length),
    }),
    [pages, sources, countries, sites, site.id, deploys],
  );
  const found = useMemo(() => (typing ? findAnything(line, own) : []), [line, own, typing]);
  const [was] = useState(recents);
  const first = useMemo(() => FIRST_KEYS.map(placeByKey).filter((f): f is Found => Boolean(f)), []);
  const shown = typing ? found : was;

  useEffect(() => setAt(0), [line]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  // What can be asked is shown by asking it: one line after another, where the words will stand.
  useEffect(() => {
    if (typing) return;
    const t = setInterval(() => setHint((n) => (n + 1) % TRY.length), 2600);
    return () => clearInterval(t);
  }, [typing]);
  useEffect(() => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }), [at]);

  const choose = (f: Found | undefined) => {
    if (!f) return;
    onClose();
    goTo(f);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (typing) choose(found[at]);
    }
  };
  const row = (f: Found, i: number) => (
    <button
      key={f.key}
      id={`find-${i}`}
      type="button"
      role="option"
      aria-selected={typing && i === at}
      onPointerMove={() => typing && i !== at && setAt(i)}
      onClick={() => choose(f)}
      className="find-row press"
    >
      <span className="find-pic">
        <Picture f={f} />
      </span>
      <span className="min-w-0 truncate font-medium">{f.label}</span>
      {f.where && (
        <span className="ml-auto shrink-0 truncate pl-3 text-[15px] text-muted max-sm:hidden">{f.where}</span>
      )}
      {f.count !== undefined && f.count > 0 && (
        <span
          className={`tnum shrink-0 text-[15px] font-semibold text-ink-2 ${f.where ? 'max-sm:ml-auto' : 'ml-auto'}`}
        >
          {compact(f.count)}
        </span>
      )}
      <Icon name="arrowRight" size={16} className={`find-go shrink-0 ${f.where || f.count ? '' : 'ml-auto'}`} />
    </button>
  );
  return createPortal(
    <div className="find-back fixed inset-0 z-50" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal aria-label="Search" className="find pop">
        <div className="find-top">
          <Icon name="search" size={20} className="shrink-0 text-muted" />
          <input
            ref={box}
            className="bare-input"
            value={line}
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={keys}
            placeholder={TRY[hint]}
            role="combobox"
            aria-label="Search RankTape"
            aria-expanded={shown.length > 0}
            aria-controls="find-list"
            aria-activedescendant={typing && found.length ? `find-${at}` : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={120}
          />
          <button type="button" onClick={onClose} className="find-esc press" aria-label="Close search">
            <span className="max-sm:hidden">esc</span>
            <Icon name="x" size={18} className="sm:hidden" />
          </button>
        </div>
        {!typing && (
          <div className="find-first">
            {first.map((f) => (
              <button key={f.key} type="button" onClick={() => choose(f)} className="find-tile press">
                <Picture f={f} size={20} />
                <span>{f.label}</span>
              </button>
            ))}
          </div>
        )}
        {(shown.length > 0 || typing) && (
          <div
            ref={list}
            id="find-list"
            role="listbox"
            aria-label={typing ? 'Found' : 'Opened lately'}
            className="find-list"
          >
            {shown.map(row)}
            {typing && !found.length && (
              <div className="px-4 py-6 text-center text-[16px] text-muted">
                Nothing here goes by that. Say it another way.
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
