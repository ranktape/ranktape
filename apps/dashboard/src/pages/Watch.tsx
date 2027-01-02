import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clicksOn } from '@ranktape/shared';
import { getJSON, toast, useData } from '../api';
import { useApp } from '../context';
import { compact, countryName, money } from '../format';
import { useLiveEvent } from '../live';
import { usePhone } from '../media';
import { navigate } from '../router';
import { Icon } from '../components/icons';
import { RowBar } from '../components/kit';
import { DimIcon, Flag, LogoTile, SiteIcon } from '../components/logos';
import { IconButton, LiveDot, Seg, Select, Spinner, useEdgeFade } from '../components/ui';
import { NoVisits } from '../components/nothing';
import { Panes } from '../components/Panes';

/**
 * The live page view. The customer's real page, with what people did on it drawn on top, and the reasons they
 * leave beside it. Everything on the right can be pointed at: hover a reason or a button and the real page
 * shows you exactly where. No recordings. Only clicks, how far people scroll, and when they leave.
 */

interface Page {
  path: string;
  views: number;
  visitors: number;
  exits: number;
  exitRate: number;
  clicks: number;
  rage: number;
  dead: number;
  online: number;
}
interface Element {
  s: string;
  l: string;
  i: number;
  clicks: number;
  people: number;
  rage: number;
  dead: number;
  ex: number;
  ey: number;
  px: number;
  py: number;
}
interface Reason {
  id: string;
  kind:
    | 'slow'
    | 'angry'
    | 'dead'
    | 'error'
    | 'doubt'
    | 'compare'
    | 'unseen'
    | 'instant'
    | 'phone'
    | 'place'
    | 'source'
    | 'language'
    | 'away';
  title: string;
  stat: string;
  statLabel: string;
  mind: string;
  fix: string;
  people: number;
  lost: number;
  confidence: 'high' | 'medium' | 'low';
  element?: { s: string; l: string };
  segment?: { dim: 'country' | 'device' | 'source' | 'lang'; value: string };
  money?: number;
}
interface Country {
  code: string;
  views: number;
  exitRate: number;
  lcp: number;
  medianMs: number;
  buyRate: number;
  note: '' | 'slow' | 'leaves' | 'buys';
}
interface Why {
  views: number;
  people: number;
  exits: number;
  exitRate: number;
  medianMs: number;
  instantShare: number;
  bought: number;
  buyRate: number;
  lcpP75: number;
  reasons: Reason[];
  countries: Country[];
  devices: Array<{ name: string; views: number; exitRate: number }>;
  sources: Array<{ name: string; views: number; exitRate: number }>;
}
interface PageData {
  path: string;
  elements: Element[];
  points: Array<{ s: string; ex: number; ey: number; px: number; py: number; k: string }>;
  reached: number[];
  why: Why;
}
interface LiveClick {
  path: string;
  s: string;
  l: string;
  ex: number;
  ey: number;
  px: number;
  py: number;
  k: string;
  i: number;
  country: string;
  device: string;
  source: string;
  at: number;
}
type Device = 'desktop' | 'mobile';
type Mode = 'dots' | 'heat' | 'off';
type How = 'probing' | 'real' | 'live' | 'copy' | 'blocked';

/**
 * How a site can be shown rarely changes from page to page, so it's only worked out once. Moving between
 * pages stays instant.
 */
const shownAs = new Map<string, How>();

/** The words for something on the page with no text of its own. Never a line of code. */
const THING: Array<[RegExp, string]> = [
  [/^h[1-6]/, 'A headline'],
  [/^p\b/, 'Some text'],
  [/^img|^picture|^svg/, 'An image'],
  [/^a\b/, 'A link'],
  [/^button/, 'A button'],
  [/^(input|textarea|select)/, 'A form field'],
  [/^nav/, 'The menu'],
  [/^header/, 'The top of the page'],
  [/^footer/, 'The bottom of the page'],
  [/^li\b/, 'A list item'],
  [/^video/, 'A video'],
];
function plainName(selector: string, label: string | undefined, names: Record<string, string>): string {
  if (label) return label;
  if (names[selector]) return names[selector]!;
  const tail = selector.split(' > ').pop() ?? '';
  return THING.find(([re]) => re.test(tail))?.[1] ?? 'Empty space';
}

const REASON_ICON: Record<Reason['kind'], ReactNode> = {
  slow: <Glyph d="M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z" />,
  angry: <Glyph d="M9 3 8 6M15 3l1 3M3 9l3 1M21 9l-3 1M9 11l11 4-4.5 1.5L14 21z" />,
  dead: <Glyph d="M6 3l12 7-5 1.6L11 17zM4 20 20 4" />,
  error: <Glyph d="M12 8v5M12 16.5v.5M10.3 4 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z" />,
  doubt: <Glyph d="M9.2 9a3 3 0 1 1 4.3 2.7c-1 .5-1.5 1.1-1.5 2.3M12 17.5v.5M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z" />,
  compare: (
    <Glyph d="M8 8V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z" />
  ),
  unseen: (
    <Glyph d="M3 3l18 18M10.6 5.2A9.7 9.7 0 0 1 12 5c6 0 9.5 7 9.5 7a15 15 0 0 1-3 3.8M6.3 6.8A15.4 15.4 0 0 0 2.5 12S6 19 12 19a9.4 9.4 0 0 0 4.5-1.1" />
  ),
  instant: <Glyph d="M13 3 5 14h6l-1 7 8-11h-6z" />,
  phone: <Glyph d="M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM11 18h2" />,
  place: <Glyph d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12ZM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />,
  source: <Glyph d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  language: <Glyph d="M4 5h9M8.5 3v2M11 5c-1 4-3.5 7-7 9M6 9c1.2 2 3 3.6 5 4.5M13 21l4-9 4 9M14.5 18h5" />,
  away: <Glyph d="M15 4h4a1 1 0 0 1 1 1v4M20 4l-7 7M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4" />,
};

function Glyph({ d }: { d: string }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={d} />
    </svg>
  );
}

const secs = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 100) / 10}s`);

// the stage: the real page in a browser window

const SIZES: Record<Device, number> = { desktop: 1280, mobile: 390 };

function Stage({
  path,
  device,
  mode,
  setMode,
  baseUrl,
  token,
  data,
  live,
  focus,
  online,
  onNavigate,
  onHover,
  onNames,
}: {
  path: string;
  device: Device;
  mode: Mode;
  setMode: (m: Mode) => void;
  baseUrl: string;
  token: string | null;
  data: PageData | null;
  live: LiveClick | null;
  focus: { s: string; scroll: boolean } | null;
  online: number;
  onNavigate: (p: string) => void;
  onHover: (s: string) => void;
  onNames: (names: Record<string, string>) => void;
}) {
  const { base } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ w: 900, h: 600 });
  const [how, setHow] = useState<How>('probing');
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const wordsRef = useRef(0);
  const serverFailedRef = useRef(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // How can this page be shown? The real page if the site allows frames. If not, the page running in a
  // sandbox under our address, so images and animations still work. A sealed copy is the last resort.
  useEffect(() => {
    setReady(false);
    readyRef.current = false;
    serverFailedRef.current = false;
    const known = shownAs.get(baseUrl);
    if (known) {
      setHow(known);
      return;
    }
    let alive = true;
    setHow('probing');
    void fetch(`${base}/watch/probe?path=${encodeURIComponent(path)}`, { credentials: 'include' })
      .then((r) => r.json() as Promise<{ frameable: boolean; words: number; status: number }>)
      .then((p) => {
        if (!alive) return;
        wordsRef.current = p.words;
        serverFailedRef.current = !p.status || p.status >= 400;
        if (serverFailedRef.current) return setHow('real');
        shownAs.set(baseUrl, p.frameable ? 'real' : 'live');
        setHow(p.frameable ? 'real' : 'live');
      })
      .catch(() => alive && setHow('real'));
    return () => {
      alive = false;
    };
  }, [base, baseUrl, path]);

  // Our script on the page says hello. If it never does, this way of showing it doesn't work for this site.
  useEffect(() => {
    if (how !== 'real' && how !== 'live') return;
    if ('__TAPE__' in window) return;
    const t = setTimeout(
      () => {
        if (readyRef.current) return;
        if (serverFailedRef.current) return setHow('blocked');
        const next: How = how === 'real' ? 'live' : 'copy';
        shownAs.set(baseUrl, next);
        setHow(next);
      },
      how === 'real' ? 4000 : 8000,
    );
    return () => clearTimeout(t);
  }, [how, path, baseUrl]);

  // The last resort has nothing to fall back to: say so instead of showing a blank.
  useEffect(() => {
    if (how !== 'copy') return;
    const t = setTimeout(() => {
      if (!readyRef.current) setHow('blocked');
    }, 8000);
    return () => clearTimeout(t);
  }, [how, path]);

  const post = useCallback(
    (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ rt: 'view', ...m }, '*'),
    [],
  );

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frame.current?.contentWindow) return;
      const m = ev.data as { rt?: string; t?: string; path?: string; s?: string; names?: Record<string, string> };
      if (!m || m.rt !== 'view') return;
      if (m.t === 'ready') {
        readyRef.current = true;
        setReady(true);
        if (m.path && m.path !== path) onNavigate(m.path.length > 1 ? m.path.replace(/\/$/, '') : m.path);
      } else if (m.t === 'go' && m.path) onNavigate(m.path);
      else if (m.t === 'hover') onHover(m.s ?? '');
      else if (m.t === 'names' && m.names) onNames(m.names);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [path, onNavigate, onHover, onNames]);

  // Whatever is known goes to the page as soon as it can be drawn.
  useEffect(() => {
    if (ready && data && data.path === path)
      post({ t: 'data', data: { elements: data.elements, points: data.points, reached: data.reached } });
  }, [ready, data, path, post]);
  useEffect(() => {
    if (ready) post({ t: 'mode', mode, lines: mode !== 'off' });
  }, [ready, mode, post]);
  useEffect(() => {
    if (ready && live && live.path === path) post({ t: 'live', click: live });
  }, [ready, live, path, post]);
  useEffect(() => {
    if (ready) post({ t: 'focus', s: focus?.s ?? '', scroll: Boolean(focus?.scroll) });
  }, [ready, focus, post]);

  const pageW = SIZES[device];
  const scale = Math.min(1, size.w / pageW);
  const pageH = Math.max(320, size.h / scale);
  const src =
    how === 'real' && token
      ? `${baseUrl}${path}#rt-view=${token}`
      : how === 'live'
        ? `${base}/watch/copy?live=1&path=${encodeURIComponent(path)}`
        : how === 'copy'
          ? `${base}/watch/copy?path=${encodeURIComponent(path)}`
          : undefined;
  const openHref = token ? `${baseUrl}${path}#rt-view=${token}` : `${baseUrl}${path}`;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px] bg-hover"
      style={{
        boxShadow:
          '0 1px 0 rgba(255,255,255,.05) inset, 0 30px 80px -30px rgba(0,0,0,.6), 0 8px 24px -8px rgba(0,0,0,.35)',
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <a
          href={openHref}
          target="_blank"
          rel="noreferrer"
          title="Open the real page"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-sunken px-2.5 py-1.5 hover:bg-hover"
        >
          <SiteIcon domain={new URL(baseUrl).hostname} size={14} />
          <span className="truncate font-mono text-[15px] text-ink-2">
            <span className="text-muted">{new URL(baseUrl).host}</span>
            {path === '/' ? '' : path}
          </span>
          {online > 0 && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[15px] text-ink-2">
              <LiveDot /> <b className="tnum font-semibold text-ink">{online}</b>
            </span>
          )}
        </a>
        <Seg className="shrink-0" role="tablist" aria-label="What to draw on the page">
          {(
            [
              ['dots', 'Clicks'],
              ['heat', 'Heat'],
            ] as Array<[Mode, string]>
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(mode === m ? 'off' : m)}
            >
              {label}
            </button>
          ))}
        </Seg>
      </div>

      <div
        ref={box}
        className={`relative min-h-0 flex-1 overflow-hidden ${device === 'mobile' ? 'bg-sunken' : 'bg-white'}`}
      >
        {src && (
          <iframe
            key={`${how}:${path}`}
            ref={frame}
            src={src}
            title={`Your page ${path}`}
            sandbox={how === 'real' ? 'allow-scripts allow-same-origin' : 'allow-scripts'}
            referrerPolicy="no-referrer"
            className="absolute top-0 origin-top-left border-0 bg-white"
            style={{
              width: pageW,
              height: pageH,
              transform: `scale(${scale})`,
              left: device === 'mobile' ? Math.max(0, (size.w - pageW * scale) / 2) : 0,
              boxShadow:
                device === 'mobile' ? '0 0 0 1px var(--border-strong), 0 24px 60px -20px rgba(0,0,0,.6)' : undefined,
            }}
          />
        )}
        {how !== 'blocked' && !ready && (
          <div className="absolute inset-0 grid place-items-center bg-surface text-muted">
            <Spinner />
          </div>
        )}
        {how === 'blocked' && (
          <div className="absolute inset-0 grid place-items-center bg-surface p-6 text-center">
            <div className="max-w-xs">
              <LogoTile size={44} className="mx-auto mb-3 rounded-xl">
                <Icon name="external" size={18} />
              </LogoTile>
              <p className="text-sm text-ink-2">This page can't be shown here.</p>
              <a
                href={openHref}
                target="_blank"
                rel="noreferrer"
                className="press mt-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-s1 px-4 text-sm font-medium text-on-s1"
              >
                Open it <Icon name="arrowRight" size={14} />
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// the right side

/**
 * The first thing an owner asks: are people staying? Small numbers stay counts, because "50%" of two people
 * means nothing.
 */
function Summary({ why, reached }: { why: Why | null; reached: number[] }) {
  if (!why) return <div className="h-[92px]" />;
  if (!why.views) return <p className="px-1 pt-1 text-[16px] text-muted">No visits to this page in this period.</p>;
  const half = reached.findIndex((r) => r < 50);
  return (
    <section className="px-1 pt-1">
      <div className="num text-[44px] leading-none">
        {why.views < 20 ? `${why.exits} of ${why.views}` : `${Math.round(why.exitRate)}%`}
      </div>
      <div className="mt-1.5 text-[16px] text-ink-2">left your site from here</div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[15px] text-muted">
        {why.medianMs > 0 && <span>Stay {secs(why.medianMs)}</span>}
        {half > 0 && <span>Half read {half * 10}% of the page</span>}
        {why.bought > 0 && <span>{why.buyRate}% buy</span>}
      </div>
    </section>
  );
}

function ReasonCard({
  r,
  i,
  currency,
  active,
  onPoint,
}: {
  r: Reason;
  i: number;
  currency: string;
  active: boolean;
  onPoint: (r: Reason | null, scroll?: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const canPoint = Boolean(r.element?.s);
  return (
    <li
      className={`rise overflow-hidden rounded-2xl transition-colors ${active ? 'bg-raised' : 'bg-surface'}`}
      style={{ '--i': i + 1 } as React.CSSProperties}
      onMouseEnter={() => canPoint && onPoint(r)}
      onMouseLeave={() => canPoint && onPoint(null)}
    >
      <button
        type="button"
        onClick={() => {
          setOpen(!open);
          if (canPoint) onPoint(r, true);
        }}
        className="press flex w-full items-center gap-3 p-3 text-left"
        aria-expanded={open}
      >
        <LogoTile size={36} className="rounded-[12px] text-ink">
          {r.segment?.dim === 'country' ? (
            <Flag code={r.segment.value} size={19} />
          ) : r.segment?.dim === 'source' ? (
            <DimIcon dim="source" value={r.segment.value} size={17} />
          ) : (
            REASON_ICON[r.kind]
          )}
        </LogoTile>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-medium">
            {r.segment?.dim === 'country'
              ? countryName(r.segment.value)
              : r.segment?.dim === 'source'
                ? `From ${r.segment.value}`
                : r.title}
          </span>
          <span className="mt-0.5 block truncate text-[15px] text-muted">
            {r.element?.l ? r.element.l : r.segment ? r.title : `${compact(r.people)} people`}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="num block text-[20px]">{r.stat}</span>
          {r.money ? (
            <span className="tnum mt-0.5 block text-[15px] text-muted">
              ≈{money(r.money, currency, { compact: true })}/mo
            </span>
          ) : (
            <span className="mt-0.5 block text-[15px] text-muted">
              {r.stat.includes('×') ? 'leave more' : 'of them'}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div className="fade-in space-y-2.5 px-3.5 pb-3.5 pt-1 text-[15px] leading-relaxed">
          <p className="text-ink-2">{r.mind}</p>
          <p>
            <b className="font-medium">Do this: </b>
            {r.fix}
          </p>
        </div>
      )}
    </li>
  );
}

function ClickList({
  elements,
  names,
  active,
  onPoint,
}: {
  elements: Element[];
  names: Record<string, string>;
  active: string;
  onPoint: (s: string, scroll?: boolean) => void;
}) {
  const shown = elements.filter((e) => clicksOn(e) > 0).slice(0, 6);
  if (!shown.length) return null;
  const max = Math.max(...shown.map(clicksOn), 1);
  return (
    <ul className="space-y-[3px]">
      {shown.map((e) => (
        <li key={e.s}>
          <button
            type="button"
            onMouseEnter={() => onPoint(e.s)}
            onMouseLeave={() => onPoint('')}
            onClick={() => onPoint(e.s, true)}
            className={`group press relative flex h-[44px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[15px] ${active === e.s ? 'outline outline-1 outline-line-strong' : ''}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate leading-tight">{plainName(e.s, e.l, names)}</span>
              <RowBar under w={(clicksOn(e) / max) * 100} />
            </span>
            {e.rage > 0 && (
              <span
                className="relative h-1.5 w-1.5 shrink-0 rounded-full bg-critical"
                title={`Clicked again and again: ${e.rage}`}
              />
            )}
            {e.dead > 0 && (
              <span
                className="relative h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                title={`Nothing happened: ${e.dead}`}
              />
            )}
            <span className="tnum w-[40px] shrink-0 text-right font-semibold">{compact(clicksOn(e))}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * For each country: how many left, out of how many came. The bar is the share who left, so a long bar is a
 * problem.
 */
function Countries({ rows, selected, onPick }: { rows: Country[]; selected: string; onPick: (code: string) => void }) {
  if (!rows.length) return null;
  return (
    <ul className="space-y-[3px]">
      {rows.slice(0, 6).map((c) => (
        <li key={c.code}>
          <button
            type="button"
            onClick={() => onPick(selected === c.code ? '' : c.code)}
            className={`press group relative flex h-[44px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[15px] ${selected === c.code ? 'outline outline-1 outline-line-strong' : ''}`}
          >
            <span className="relative">
              <Flag code={c.code} size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate leading-tight">{countryName(c.code)}</span>
              <RowBar under w={c.exitRate} hue="var(--ring-bad)" />
            </span>
            <span className="tnum w-[84px] shrink-0 text-right text-ink-2">
              {Math.round((c.views * c.exitRate) / 100)} of {compact(c.views)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 px-1 card-h">{label}</h3>
      {children}
    </section>
  );
}

// live strip

function LiveStrip({
  items,
  names,
  onPoint,
}: {
  items: LiveClick[];
  names: Record<string, string>;
  onPoint: (s: string) => void;
}) {
  const strip = useEdgeFade<HTMLDivElement>();
  if (!items.length) return null;
  return (
    <div
      ref={strip}
      className="edge-fade no-scrollbar flex h-[34px] shrink-0 items-center gap-1.5 overflow-x-auto"
      aria-live="off"
    >
      <span className="flex shrink-0 items-center pl-1 pr-1.5 text-muted">
        <LiveDot on />
      </span>
      {items.map((c) => (
        <button
          key={`${c.at}:${c.s}:${c.k}:${c.ex}`}
          type="button"
          onClick={() => onPoint(c.s)}
          className="feed-in press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-hover pl-1.5 pr-2.5 text-[15px]"
        >
          {c.country ? <Flag code={c.country} size={14} round /> : null}
          {c.k === 'r' && <span className="h-1.5 w-1.5 rounded-full bg-critical" />}
          {c.k === 'd' && <span className="h-1.5 w-1.5 rounded-full bg-warning" />}
          <span className="max-w-[150px] truncate">{plainName(c.s, c.l, names)}</span>
          {c.path && <span className="max-w-[90px] truncate font-mono text-[15px] text-muted">{c.path}</span>}
        </button>
      ))}
    </div>
  );
}

// the page

const PERIOD_LABELS: Array<[string, string]> = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
];

export default function Watch() {
  const { base, site, route, isShare, canEdit } = useApp();
  const period = route.params.p ?? '30d';
  const phone = usePhone();
  // On a phone the page opens as phones show it: a computer's page would be too small to read there.
  const device: Device = route.params.d === 'mobile' || (phone && route.params.d !== 'desktop') ? 'mobile' : 'desktop';
  const country = route.params.c ?? '';
  const [mode, setMode] = useState<Mode>('dots');

  const list = useData<{ pages: Page[]; token: string | null; base: string }>(
    `${base}/watch/pages?period=${period}`,
    60_000,
  );
  const pages = list.data?.pages ?? [];
  const path = route.params.page ?? pages[0]?.path ?? '/';

  const q = new URLSearchParams({ path, period, device });
  if (country) q.set('country', country);
  const page = useData<PageData>(list.data ? `${base}/watch/page?${q}` : null);

  const setParam = useCallback(
    (patch: Record<string, string | null>) => {
      const next: Record<string, string> = { ...route.params };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === '') delete next[k];
        else next[k] = v;
      }
      navigate({ params: next }, { replace: true });
    },
    [route.params],
  );
  const setPath = useCallback((p: string) => setParam({ page: p }), [setParam]);

  // live
  const [last, setLast] = useState<LiveClick | null>(null);
  const [recent, setRecent] = useState<LiveClick[]>([]);
  const [online, setOnline] = useState<Record<string, number>>({});
  const queue = useRef<LiveClick[]>([]);
  type Totals = { pages?: Array<{ name: string; count: number }> };
  const applyStats = (st: Totals) => setOnline(Object.fromEntries((st.pages ?? []).map((p) => [p.name, p.count])));
  const liveBase = isShare ? null : base;
  useLiveEvent<LiveClick[]>(liveBase, 'clicks', (items) => void queue.current.push(...items));
  useLiveEvent<Totals>(liveBase, 'stats', applyStats);
  useLiveEvent<{ stats: Totals }>(liveBase, 'snapshot', (m) => applyStats(m.stats));
  useEffect(() => {
    if (isShare) return;
    // One click at a time, so a burst reads as people clicking, not a flash.
    const t = setInterval(() => {
      const c = queue.current.shift();
      if (!c) return;
      if (queue.current.length > 40) queue.current.splice(0, queue.current.length - 40);
      setLast(c);
      setRecent((r) => [c, ...r].slice(0, 24));
    }, 260);
    return () => clearInterval(t);
  }, [isShare]);

  const visibleLive = useMemo(() => {
    if (!last) return null;
    const dev = device === 'mobile' ? last.device !== 'desktop' : last.device === 'desktop';
    return dev && (!country || last.country === country) ? last : null;
  }, [last, device, country]);

  // pointing at the real page
  const [focus, setFocus] = useState<{ s: string; scroll: boolean } | null>(null);
  const [hoverFromPage, setHoverFromPage] = useState('');
  const point = useCallback((s: string, scroll = false) => setFocus(s ? { s, scroll } : null), []);
  const pointReason = useCallback(
    (r: Reason | null, scroll = false) => setFocus(r?.element?.s ? { s: r.element.s, scroll } : null),
    [],
  );

  // what clicked things are called, read from the page itself
  const [named, setNamed] = useState<{ path: string; names: Record<string, string> }>({ path: '', names: {} });
  const onNames = useCallback(
    (names: Record<string, string>) =>
      setNamed((n) => ({ path, names: n.path === path ? { ...n.names, ...names } : names })),
    [path],
  );
  const names = named.path === path ? named.names : {};

  // "Open on your site": this page on the real site, with what visitors did drawn on it (the Owner Lens)
  const openLens = useCallback(async () => {
    // The tab opens inside the click, so the browser lets it; it goes to the page once the short-lived link
    // is made.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const { url } = await getJSON<{ url: string }>(`${base}/watch/lens?${new URLSearchParams({ path, period })}`);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      toast((e as Error).message, 'bad');
    }
  }, [base, path, period]);

  const nav = useEdgeFade<HTMLDivElement>();
  const why = page.data?.path === path ? page.data.why : null;
  const elements = page.data?.path === path ? page.data.elements : [];
  const reached = page.data?.path === path ? page.data.reached : [];
  const [panelH, setPanelH] = useState<number | null>(null);
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = area.current;
      if (el)
        setPanelH(Math.max(520, Math.round(window.innerHeight - el.getBoundingClientRect().top - window.scrollY - 12)));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [Boolean(list.data)]);

  if (isShare) return null;
  if (!list.data && !list.error) {
    return (
      <div className="grid h-[70vh] place-items-center text-muted">
        <Spinner />
      </div>
    );
  }
  const noData = list.data && !pages.length;
  /** the real page, and what is pressed on it as it happens */
  const stage = (
    <>
      {noData ? (
        <div className="card grid flex-1 place-items-center p-8 text-center">
          <NoVisits icon="eye" title="No page to show yet">
            Each page appears here after its first visit.
          </NoVisits>
        </div>
      ) : (
        list.data?.token && (
          <Stage
            path={path}
            device={device}
            mode={mode}
            setMode={setMode}
            baseUrl={list.data.base}
            token={list.data.token}
            data={page.data ?? null}
            live={visibleLive}
            focus={focus}
            online={online[path] ?? pages.find((p) => p.path === path)?.online ?? 0}
            onNavigate={setPath}
            onHover={setHoverFromPage}
            onNames={onNames}
          />
        )
      )}
      <LiveStrip items={recent} names={names} onPoint={(s) => point(s, true)} />
    </>
  );
  const reasons = why && why.reasons.length > 0 && (
    <Part label="Why they leave">
      <ul className="space-y-1.5">
        {why.reasons.map((r, i) => (
          <ReasonCard
            key={r.id}
            r={r}
            i={i}
            currency={site.currency}
            active={focus?.s === r.element?.s && Boolean(r.element?.s)}
            onPoint={pointReason}
          />
        ))}
      </ul>
    </Part>
  );
  const clicks = elements.length > 0 && (
    <Part label="What they click">
      <ClickList elements={elements} names={names} active={focus?.s || hoverFromPage} onPoint={point} />
    </Part>
  );
  const who = why && why.countries.length > 0 && (
    <Part label="Who leaves">
      <Countries rows={why.countries} selected={country} onPick={(c) => setParam({ c })} />
    </Part>
  );

  return (
    <div className="mx-auto w-full max-w-[1520px] px-3 pb-[var(--dock)] pt-1 sm:px-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Seg role="tablist" aria-label="Live view">
          <button type="button" role="tab" aria-selected>
            Pages
          </button>
          <button type="button" role="tab" aria-selected={false} onClick={() => navigate({ view: 'live', params: {} })}>
            World
          </button>
        </Seg>
        <div
          ref={nav}
          data-guide="pages"
          className="edge-fade no-scrollbar flex min-w-0 flex-1 basis-[280px] items-center gap-1 overflow-x-auto max-sm:order-last max-sm:basis-full"
          role="tablist"
          aria-label="Pages"
        >
          {pages.slice(0, 14).map((p) => {
            const here = online[p.path] ?? p.online;
            const sel = p.path === path;
            return (
              <button
                key={p.path}
                type="button"
                role="tab"
                aria-selected={sel}
                onClick={() => setPath(p.path)}
                className={`press flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 font-mono text-[15px] transition-colors max-sm:h-10 ${sel ? 'bg-s1 font-medium text-on-s1' : 'bg-surface text-ink-2 hover:text-ink'}`}
              >
                {here > 0 && <span className="h-1.5 w-1.5 rounded-full bg-good" />}
                <span className="max-w-[200px] truncate">{p.path}</span>
                {here > 0 && <span className="tnum font-sans text-[15px] font-semibold">{here}</span>}
              </button>
            );
          })}
        </div>
        <div className="flex max-w-full items-center gap-2 max-sm:ml-auto max-sm:gap-1">
          <Seg role="tablist" aria-label="Screen">
            <button
              type="button"
              role="tab"
              aria-selected={device === 'desktop'}
              title="Computers"
              aria-label="Computers"
              onClick={() => setParam({ d: phone ? 'desktop' : null })}
            >
              <Icon name="laptop" size={16} />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={device === 'mobile'}
              title="Phones"
              aria-label="Phones"
              onClick={() => setParam({ d: phone ? null : 'mobile' })}
            >
              <Icon name="phone" size={16} />
            </button>
          </Seg>
          {phone ? (
            <Select
              value={period}
              onChange={(e) => setParam({ p: e.target.value === '30d' ? null : e.target.value })}
              aria-label="Period"
              className="!h-10 !w-[112px] !rounded-full !pl-3 !bg-transparent font-medium"
            >
              {PERIOD_LABELS.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </Select>
          ) : (
            <Seg role="tablist" aria-label="Period">
              {PERIOD_LABELS.map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={period === v}
                  onClick={() => setParam({ p: v === '30d' ? null : v })}
                >
                  {label}
                </button>
              ))}
            </Seg>
          )}
          {canEdit && !noData && !phone && (
            <IconButton
              icon="external"
              label="Open on your site, with what people did drawn on it"
              onClick={() => void openLens()}
            />
          )}
        </div>
      </div>

      {phone && !noData ? (
        // On a phone the page is one screen, and why people leave, what they press and who leaves are the
        // next ones.
        <Panes
          id="watch"
          panes={[
            {
              key: 'page',
              label: 'Page',
              icon: 'eye',
              body: <div className="flex h-[calc(100dvh-222px-var(--dock))] min-h-[360px] flex-col gap-2">{stage}</div>,
            },
            {
              key: 'why',
              label: 'Why they leave',
              icon: 'logout',
              body: (
                <>
                  <Summary why={why} reached={reached} />
                  {reasons}
                </>
              ),
            },
            clicks && { key: 'clicks', label: 'Clicks', icon: 'click', body: clicks },
            who && {
              key: 'who',
              label: 'Who leaves',
              icon: 'globe',
              body: who,
            },
          ]}
        />
      ) : (
        <div
          ref={area}
          className={`grid grid-cols-1 gap-3 ${noData ? '' : 'lg:grid-cols-[minmax(0,1fr)_356px]'}`}
          style={panelH ? ({ '--watch-h': `${panelH}px` } as React.CSSProperties) : undefined}
        >
          <div className="flex h-[72vh] min-w-0 flex-col gap-2 lg:h-[var(--watch-h)]">{stage}</div>
          <aside
            hidden={Boolean(noData)}
            className="no-scrollbar min-w-0 space-y-3 pb-6 lg:h-[var(--watch-h)] lg:overflow-y-auto"
          >
            <Summary why={why} reached={reached} />
            {reasons}
            {clicks}
            {who}
          </aside>
        </div>
      )}
    </div>
  );
}
