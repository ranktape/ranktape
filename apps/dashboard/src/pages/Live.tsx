import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { visitorPosition } from '@ranktape/shared';
import { didWords } from '@ranktape/shared/src/did';
import { useData, withShare } from '../api';
import { useApp } from '../context';
import { navigate } from '../router';
import { openLive } from '../components/open';
import { cameFrom, placeOf } from '../components/visit';
import { channelLabel, compact, countryName, deviceLabel, duration, money, timeAgo, titleCase } from '../format';
import { LiveGlobe, type GlobeVisitor, type LiveGlobeHandle } from '../components/LiveGlobe';
import { CountUp, PathChip } from '../components/kit';
import { DeviceIcon, DimIcon, Flag } from '../components/logos';
import { FaceBadge } from '../components/face';
import { Icon } from '../components/icons';
import { LiveDot, Seg } from '../components/ui';
import { LineButton, useNobodyYet } from '../components/nothing';
import { skyBar } from '../theme';
import { useAwake } from '../awake';
import { useSeen } from '../online';
import { middleOf } from '../components/earthPlaces';
import { isKept, rowOf, type By, type Kept } from '../onGlobe';

const EarthShare = lazy(() => import('../components/EarthShare'));

interface LiveVisitor {
  id: string;
  name: string;
  animal: string;
  hue: number;
  country: string;
  region: string;
  city: string;
  lat: number | null;
  lon: number | null;
  device: string;
  browser: string;
  os: string;
  channel: string;
  source: string;
  /** how the source is known. With no source, "reopen": a tab left open, picked up again. */
  via?: string;
  /**
   * someone with no trail, traced a moment after they arrive: what first brought them, or null for a first
   * visit
   */
  earlier?: { first_seen: string; source: string; channel: string } | null;
  referrer: string;
  campaign: string;
  linkId: string;
  entry: string;
  path: string;
  title: string;
  startedAt: number;
  lastSeen: number;
  pageviews: number;
  events: number;
  revenue: number;
  value: number;
  intent: number;
  frustrated: boolean;
  hesitating: boolean;
  state: 'active' | 'idle';
  leaving: boolean;
  last: { kind: string; label: string; at: number };
  userId: string;
}

interface FeedItem {
  id: string;
  at: number;
  kind: 'arrive' | 'page' | 'event' | 'revenue' | 'click' | 'rage' | 'dead' | 'hesitate' | 'error' | 'identify';
  event?: string;
  visitor: string;
  name: string;
  animal: string;
  hue: number;
  label: string;
  amount?: number;
  currency?: string;
  country: string;
  city: string;
  /** where on the Earth; null: only the country is known, or nothing */
  lat: number | null;
  lon: number | null;
  source: string;
  path: string;
}

interface LiveStats {
  online: number;
  active: number;
  value: number;
  currency: string;
  countries: Array<{ name: string; count: number }>;
  sources: Array<{ name: string; count: number }>;
  devices: Array<{ name: string; count: number }>;
  pages: Array<{ name: string; count: number }>;
  clicks30m: number;
  visitors30m: number;
}

interface ReplayPoint {
  t: number;
  lat: number | null;
  lon: number | null;
  country: string;
  city: string;
  channel: string;
  source: string;
  pages: number;
  revenue: number;
  hue: number;
  /** a playful name and a face seed: the same visitor keeps both all day */
  name?: string;
  f?: string;
}

/** What happened, as a small glyph (no emoji: they look different on every computer). */
const FEED_GLYPH: Record<FeedItem['kind'], { icon: string; tone?: string }> = {
  arrive: { icon: 'arrowRight' },
  page: { icon: 'eye' },
  event: { icon: 'bolt' },
  revenue: { icon: 'money', tone: 'text-money' },
  click: { icon: 'links' },
  rage: { icon: 'bolt', tone: 'text-down-bad' },
  dead: { icon: 'x', tone: 'text-down-bad' },
  hesitate: { icon: 'pause', tone: 'text-warning' },
  error: { icon: 'info', tone: 'text-down-bad' },
  identify: { icon: 'key' },
};

/** A short verb for the first line; the details (page, link, button) go on the second. */
const VERB: Record<FeedItem['kind'], string> = {
  arrive: 'arrived',
  page: 'viewing',
  event: 'did',
  revenue: 'paid',
  click: 'clicked a link',
  rage: 'kept pressing',
  dead: 'clicked, nothing happened',
  hesitate: 'hesitated',
  error: 'hit an error',
  identify: 'signed in',
};
function verb(f: FeedItem): string {
  return f.kind === 'event' ? didWords(f.event || f.label) : VERB[f.kind];
}

const place = (city: string, country: string) => placeOf({ city, region: '', country });
type Tab = 'people' | 'activity' | 'now';
const CARD_KEY = 'rt_live_card';

/** Nobody online. Before the first visit ever there is no last day to watch, so it offers the line instead. */
function Quiet() {
  const { canEdit } = useApp();
  const { known, never, line } = useNobodyYet();
  // "0 online now" stands right over it: nothing to add, unless nobody ever came.
  if (!known || !never) return null;
  return (
    <div className="mt-3 pt-1 text-[15px] text-muted">
      Waiting for your first visitor.
      {canEdit && (
        <div className="mt-3 empty:hidden">
          <LineButton line={line} />
        </div>
      )}
    </div>
  );
}

export default function Live() {
  const { base, site } = useApp();
  const [visitors, setVisitors] = useState<Map<string, LiveVisitor>>(() => new Map());
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const [stats, setStats] = useState<LiveStats | null>(null);
  const [conn, setConn] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'live' | 'replay'>('live');
  const [tab, setTab] = useState<Tab>('people');
  const [now, setNow] = useState(Date.now());
  const globe = useRef<LiveGlobeHandle>(null);
  const area = useRef<HTMLElement>(null);
  const [areaH, setAreaH] = useState<number | null>(null);
  const vref = useRef(visitors);
  vref.current = visitors;
  const modeNow = useRef(mode);
  modeNow.current = mode;
  /** who struck the Earth last, for the one line of a full screen */
  const [landed, setLanded] = useState<FeedItem | null>(null);
  const info = useData<{ valueModel: { explanation: string; currency: string } }>(`${base}/live?feed=1`);

  // The globe fills the rest of the window.
  useLayoutEffect(() => {
    const fit = () => {
      const el = area.current;
      if (el)
        setAreaH(Math.max(520, Math.round(window.innerHeight - (el.getBoundingClientRect().top + window.scrollY))));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(skyBar, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  // The live stream: a snapshot, then changes as they happen.
  useEffect(() => {
    const es = new EventSource(withShare(`${base}/live/stream`), { withCredentials: true });
    const on = <T,>(name: string, fn: (d: T) => void) =>
      es.addEventListener(name, (e) => fn(JSON.parse((e as MessageEvent).data) as T));
    on<{ visitors: LiveVisitor[]; feed: FeedItem[]; stats: LiveStats }>('snapshot', (d) => {
      setVisitors(new Map(d.visitors.map((v) => [v.id, v])));
      setFeed(d.feed);
      setStats(d.stats);
      setConn('live');
    });
    on<LiveVisitor[]>('visitors', (list) =>
      setVisitors((m) => {
        const n = new Map(m);
        for (const v of list) n.set(v.id, v);
        return n;
      }),
    );
    on<string[]>('gone', (ids) => {
      if (modeNow.current === 'live') for (const id of ids) globe.current?.depart(id);
      setVisitors((m) => {
        const n = new Map(m);
        for (const id of ids) n.delete(id);
        return n;
      });
    });
    on<FeedItem[]>('feed', (items) => {
      setFeed((f) => [...[...items].reverse(), ...f].slice(0, 200));
      setFresh(new Set(items.map((i) => i.id)));
      for (const it of items) {
        if (it.kind !== 'arrive' && it.kind !== 'revenue' && it.kind !== 'click') continue;
        // The day being replayed is another day.
        if (modeNow.current !== 'live') continue;
        const pos = it.lat !== null && it.lon !== null ? [it.lat, it.lon] : visitorPosition(it.country);
        if (!pos) continue;
        const amount =
          it.kind === 'revenue' && it.amount ? `+${money(it.amount, it.currency || site.currency)}` : undefined;
        if (it.kind === 'arrive') globe.current?.arrive(it.visitor, pos[0]!, pos[1]!, () => setLanded(it));
        else globe.current?.ripple(pos[0]!, pos[1]!, it.kind === 'revenue' ? 'money' : 'click', amount);
      }
    });
    on<LiveStats>('stats', setStats);
    es.onopen = () => setConn('live');
    es.onerror = () => setConn(es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
    return () => es.close();
  }, [base, site.currency]);

  const people = useMemo(
    () =>
      [...visitors.values()].sort((a, b) => b.revenue - a.revenue || b.intent - a.intent || b.lastSeen - a.lastSeen),
    [visitors],
  );
  useSeen(stats && conn !== 'offline' ? people.length : null);
  const sel = selected ? (visitors.get(selected) ?? null) : null;
  const byCountry = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of visitors.values()) if (v.country) m.set(v.country, (m.get(v.country) ?? 0) + 1);
    return m;
  }, [visitors]);
  const initial = useMemo(() => {
    const top = stats?.countries[0]?.name;
    const p = top ? visitorPosition(top) : null;
    return p ? { lat: p[0], lon: p[1] } : undefined;
    // Only the first snapshot decides where the globe starts. eslint-disable-next-line
    // react-hooks/exhaustive-deps
  }, [stats !== null]);

  // On a phone the card is one small pill until it is opened, and stays the way it was left. With nobody here
  // when they come it is open by itself: it says what to press. It folds away for the first person who lands,
  // and never opens by itself again. On a computer there is room for it.
  const [asked, setAsked] = useState(() => localStorage.getItem(CARD_KEY));
  const [empty, setEmpty] = useState<boolean | null>(null);
  if (stats && empty === null) setEmpty(!people.length);
  else if (empty && people.length) setEmpty(false);
  const card = asked ? asked === '1' : empty === true;
  // Until the first count arrives there is no pill: it would only be a dash that turns into something else.
  const pill = !card && (stats !== null || conn === 'offline');
  const turnCard = (open: boolean) => {
    setAsked(open ? '1' : '0');
    try {
      localStorage.setItem(CARD_KEY, open ? '1' : '0');
    } catch {}
  };

  // One thing on the card pressed: only the people it is true of stay on the globe and in the list.
  const [kept, setKept] = useState<Kept | null>(null);
  const [leaned, setLeaned] = useState(false);
  const shown = useMemo(() => (kept ? people.filter((v) => isKept(v, kept)) : people), [people, kept]);
  const whole = () => {
    setSelected(null);
    setKept(null);
    globe.current?.reset();
  };
  const keep = (next: Kept) => {
    if (kept?.by === next.by && kept.value === next.value) return whole();
    setKept(next);
    setSelected(null);
    const spots = people.flatMap((v) =>
      isKept(v, next) && v.lat !== null && v.lon !== null
        ? [{ lat: v.lat, lon: v.lon, country: v.country, n: 1, paid: 0 }]
        : [],
    );
    const middle = middleOf(spots);
    // One country is leaned into; people from many are seen from far enough to see them all.
    if (middle)
      globe.current?.focus(middle.lat, middle.lon, new Set(spots.map((x) => x.country)).size === 1 ? undefined : 1);
  };
  // The last of them left: everybody is back.
  useEffect(() => {
    if (kept && !shown.length) setKept(null);
  }, [kept, shown.length]);

  const choose = (id: string | null) => {
    // Beside everything that is open: on a phone the card makes room for the Earth.
    if (!id && !selected && !kept) return card ? turnCard(false) : undefined;
    if (!id) return whole();
    setSelected(id);
    const v = visitors.get(id);
    if (v && v.lat !== null && v.lon !== null) globe.current?.focus(v.lat, v.lon);
  };

  // The globe gets the whole stage by default; the people list waits behind one key.
  const [panel, setPanel] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [sheet, setSheet] = useState(false);
  // Nothing but the Earth and its people, turning slowly among the stars: made to be left on. The rest is
  // off, and the screen stays on.
  const [calm, setCalm] = useState(false);
  useAwake(calm);
  const goCalm = () => {
    setSelected(null);
    setKept(null);
    setPanel(false);
    setSheet(false);
    setMode('live');
    setCalm(true);
    // An iPhone has no full screen for a part of a page: there it covers the page instead.
    void area.current?.requestFullscreen?.().catch(() => undefined);
  };
  const leaveCalm = () => {
    setCalm(false);
    if (document.fullscreenElement) void document.exitFullscreen();
  };
  useEffect(() => {
    if (!calm) return;
    const left = () => !document.fullscreenElement && setCalm(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setCalm(false);
    document.addEventListener('fullscreenchange', left);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('fullscreenchange', left);
      window.removeEventListener('keydown', key);
    };
  }, [calm]);
  const list = (
    <>
      {tab === 'people' &&
        (shown.length ? (
          <ul className="space-y-0.5">
            {shown.map((v) => (
              <PersonRow
                key={v.id}
                v={v}
                now={now}
                active={selected === v.id}
                currency={site.currency}
                onClick={() => choose(v.id)}
              />
            ))}
          </ul>
        ) : (
          <QuietState />
        ))}
      {tab === 'activity' &&
        (feed.length ? (
          <ul className="space-y-0.5">
            {feed.slice(0, 120).map((f) => (
              <FeedRow
                key={f.id}
                f={f}
                now={now}
                fresh={fresh.has(f.id)}
                onPick={visitors.has(f.visitor) ? () => choose(f.visitor) : undefined}
              />
            ))}
          </ul>
        ) : (
          <QuietState />
        ))}
    </>
  );
  const tabs = (
    <Seg className="w-full" role="tablist">
      {(['people', 'activity'] as const).map((t) => (
        <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className="flex-1">
          {t === 'people' ? (
            <>
              People <span className="tnum text-muted">{shown.length || ''}</span>
            </>
          ) : (
            'Activity'
          )}
        </button>
      ))}
    </Seg>
  );
  // What just happened, for a few seconds: the stage stays clean when nothing is going on.
  const recent = feed.filter((f) => now - f.at < 20_000).slice(0, 3);

  return (
    <section
      ref={area}
      className={`earth-space relative overflow-hidden lg:-mt-[72px] ${calm ? 'calm' : ''}`}
      style={{ height: areaH ? `${areaH}px` : 'calc(100vh - 60px)' } as CSSProperties}
    >
      {stats !== null || mode === 'replay' ? (
        <GlobeArea
          mode={mode}
          people={shown}
          selected={selected}
          onSelect={choose}
          globeRef={globe}
          initial={initial}
          byCountry={byCountry}
          aside={panel && mode === 'live'}
          calm={calm}
          card={card}
          onLean={setLeaned}
        />
      ) : (
        <div className="grid h-full place-items-center text-sm text-muted">
          <span className="inline-flex items-center gap-2">
            <LiveDot on={false} /> Connecting…
          </span>
        </div>
      )}

      <button
        type="button"
        onClick={() => turnCard(true)}
        aria-expanded={card}
        title="From where, on which pages, on what"
        className={`live-pill space-pill absolute left-3 top-3 z-10 sm:!hidden ${pill ? '' : 'shut'}`}
      >
        <LiveDot on={conn === 'live'} />
        <span className="tnum font-semibold">{stats ? compact(people.length) : '—'}</span>
        {conn === 'offline' ? 'offline' : 'online now'}
        <Icon name="chevronDown" size={14} className="text-muted" />
      </button>

      <div
        className={`live-card ${card ? '' : 'shut'} absolute left-3 right-3 top-3 z-10 rounded-[16px] bg-surface p-3.5 shadow-[var(--card-shadow),0_18px_40px_-24px_rgba(0,0,0,0.45)] sm:left-5 sm:right-auto sm:top-5 sm:w-[372px] sm:p-4 lg:top-[92px]`}
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <LiveDot on={conn === 'live'} />
              <span className="num text-[30px] sm:text-[34px]">
                {stats ? (
                  <CountUp value={people.length} format={(v) => compact(v)} />
                ) : (
                  <span className="text-faint">—</span>
                )}
              </span>
              <span className="min-w-0 truncate text-[15px] leading-tight text-ink-2">
                {conn === 'offline' ? 'offline' : 'online now'}
                {(stats?.value ?? 0) >= 1 && (
                  <span className="block font-semibold text-money" title={info.data?.valueModel.explanation}>
                    worth ≈{money(Math.round(stats!.value), stats!.currency, { compact: true })}
                  </span>
                )}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMode(mode === 'replay' ? 'live' : 'replay');
                setSelected(null);
                setKept(null);
                globe.current?.overview();
              }}
              aria-pressed={mode === 'replay'}
              title={mode === 'replay' ? 'Back to right now' : 'Watch the last 24 hours on the Earth'}
              className={`key key-sm inline-flex items-center gap-1.5 px-2.5 text-[15px] font-medium ${mode === 'replay' ? 'is-on' : ''}`}
            >
              <Icon name={mode === 'replay' ? 'live' : 'history'} size={15} />
              {mode === 'replay' ? 'Now' : '24h'}
            </button>
            <button
              type="button"
              onClick={() => navigate({ view: 'watch', params: {} })}
              title="Each page, live: where people click and how far they read"
              className="key key-sm inline-flex items-center gap-1.5 px-2.5 text-[15px] font-medium"
            >
              Pages
              <Icon name="arrowRight" size={14} className="hidden sm:block" />
            </button>
            <button
              type="button"
              onClick={() => turnCard(false)}
              aria-label="Close"
              title="Close"
              className="key key-sm key-icon sm:!hidden"
            >
              <Icon name="chevronDown" size={16} className="rotate-180" />
            </button>
          </div>
        </div>
        {stats && mode === 'live' && people.length === 0 && (
          // Labels with nothing beside them read like a fault: say what is true, and what to press.
          <Quiet />
        )}
        {stats && mode === 'live' && people.length > 0 && (
          <div className="mt-3 space-y-1.5 pt-3">
            {ROWS.map((r) => (
              <ChipRow key={r.by} row={r} chips={rowOf(people, r.by)} kept={kept} onKeep={keep} />
            ))}
          </div>
        )}
      </div>

      {mode === 'live' && (
        <button
          type="button"
          onClick={() => setPanel(!panel)}
          aria-expanded={panel}
          className={`space-pill absolute right-5 top-[92px] z-10 !hidden transition-[right] duration-300 lg:!inline-flex ${panel ? '!right-[392px]' : ''}`}
        >
          <Icon name="visitors" size={16} /> People{' '}
          <span className="tnum font-semibold text-muted">{people.length}</span>
        </button>
      )}

      {mode === 'live' && (
        <aside
          aria-hidden={!panel}
          className={`absolute bottom-5 right-5 top-[92px] z-10 hidden w-[360px] flex-col rounded-[16px] bg-surface shadow-[var(--card-shadow),0_24px_60px_-30px_rgba(0,0,0,0.55)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] lg:flex ${panel ? '' : 'pointer-events-none translate-x-[calc(100%+24px)] opacity-0'}`}
        >
          <div className="flex items-center gap-2 p-3 pb-2">
            {tabs}
            <StageKey icon="x" label="Close" onClick={() => setPanel(false)} />
          </div>
          <div className="scroll-thin flex-1 overflow-y-auto px-2 pb-3">{list}</div>
        </aside>
      )}

      {mode === 'live' && !sel && recent.length > 0 && (
        <ul
          className="pointer-events-none absolute bottom-5 left-5 z-10 hidden w-[372px] space-y-1.5 lg:block"
          aria-label="Latest activity"
        >
          {recent.map((f) => (
            <li
              key={f.id}
              className={`flex items-center gap-2.5 rounded-[12px] bg-surface px-3 py-2 text-[15px] shadow-[var(--card-shadow)] ${fresh.has(f.id) ? 'feed-in' : ''}`}
            >
              <FaceBadge seed={f.visitor} source={f.source} size={28} paid={f.kind === 'revenue'} />
              <span className="min-w-0 flex-1 truncate">
                <b className="font-medium">{titleCase(f.name)}</b>{' '}
                <span className={f.kind === 'revenue' ? 'font-semibold text-money' : 'text-muted'}>
                  {verb(f)}
                  {f.kind === 'revenue' && f.amount ? ` ${money(f.amount, f.currency || site.currency)}` : ''}
                </span>{' '}
                {f.path && f.kind !== 'revenue' && <span className="font-mono text-[15px] text-ink-2">{f.path}</span>}
              </span>
              <span className="tnum shrink-0 text-[15px] text-faint">{timeAgo(f.at, now)}</span>
            </li>
          ))}
        </ul>
      )}

      <div
        className={`absolute bottom-5 z-10 hidden flex-col gap-1.5 transition-[right] duration-300 lg:flex ${panel && mode === 'live' ? 'right-[392px]' : 'right-5'}`}
      >
        <StageKey space icon="download" label="Make a picture to post" onClick={() => setSharing(true)} />
        <StageKey space icon="expand" label="Full screen" onClick={goCalm} />
        <span className="h-2" aria-hidden />
        <StageKey space icon="plus" label="Zoom in" onClick={() => globe.current?.zoomBy(1.35)} />
        <StageKey space icon="minus" label="Zoom out" onClick={() => globe.current?.zoomBy(1 / 1.35)} />
        <StageKey space icon="globe" label="Whole Earth" onClick={whole} />
      </div>
      {!sel && !sheet && mode === 'live' && (
        <div className="absolute bottom-[calc(16px+var(--dock))] right-3 z-10 flex flex-col gap-1.5 lg:hidden">
          <StageKey space icon="download" label="Make a picture to post" onClick={() => setSharing(true)} />
          <StageKey space icon="expand" label="Full screen" onClick={goCalm} />
        </div>
      )}

      {mode === 'live' && !sel && !sheet && (kept || leaned) && (
        <div
          className={`fade-in absolute bottom-[calc(16px+var(--dock))] left-1/2 z-10 -translate-x-1/2 lg:bottom-5 ${panel ? 'lg:left-[calc(50%-186px)]' : ''}`}
        >
          {kept ? (
            <KeptPill
              kept={kept}
              n={shown.length}
              onList={() => {
                setTab('people');
                if (window.matchMedia('(min-width: 1024px)').matches) setPanel(true);
                else setSheet(true);
              }}
              onClear={whole}
            />
          ) : (
            <button type="button" onClick={whole} className="space-pill">
              <Icon name="globe" size={16} /> Whole Earth
            </button>
          )}
        </div>
      )}

      {mode === 'live' && !sel && !sheet && !kept && !leaned && (
        <button
          type="button"
          onClick={() => setSheet(true)}
          className="space-pill absolute bottom-[calc(16px+var(--dock))] left-1/2 z-10 -translate-x-1/2 lg:!hidden"
        >
          <Icon name="visitors" size={16} /> People{' '}
          <span className="tnum font-semibold text-muted">{people.length}</span>
        </button>
      )}
      {mode === 'live' && !sel && sheet && (
        <div className="absolute inset-0 z-20 lg:hidden" onClick={() => setSheet(false)}>
          <div className="fade-in absolute inset-0 bg-black/25" />
          <div
            className="sheet-in absolute inset-x-0 bottom-0 flex h-[64%] flex-col rounded-t-[20px] bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSheet(false)}
              className="flex w-full justify-center pb-1 pt-2.5"
              aria-label="Close the list"
            >
              <span className="h-1.5 w-10 rounded-full bg-line-strong" />
            </button>
            <div className="flex items-center gap-2 px-3 pb-2">
              <div className="min-w-0 flex-1">{tabs}</div>
              <StageKey icon="x" label="Close" onClick={() => setSheet(false)} />
            </div>
            <div className="scroll-thin flex-1 overflow-y-auto px-2 pb-3">{list}</div>
          </div>
        </div>
      )}

      {sharing && (
        <Suspense fallback={null}>
          <EarthShare onClose={() => setSharing(false)} now={mode === 'live' && people.length ? people : undefined} />
        </Suspense>
      )}

      {sel && mode === 'live' && (
        <PersonCard
          v={sel}
          now={now}
          currency={site.currency}
          onClose={() => {
            setSelected(null);
            if (!kept) globe.current?.overview();
          }}
        />
      )}
      {calm && <CalmWords n={people.length} landed={landed} />}
      {calm && <Leave onClick={leaveCalm} />}
    </section>
  );
}

/** A small keycap floating on the stage. */
function StageKey({
  icon,
  label,
  onClick,
  active,
  space,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  active?: boolean;
  space?: boolean;
}) {
  // On a white card it's a word-like key; floating over space it's a small round key that shows in both
  // themes.
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={space ? 'space-key' : `key key-sm key-icon ${active ? 'is-on' : ''}`}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

/** The card's rows: what a person is, and how each is written. */
const ROWS: Array<{ by: By; label: string; most: number }> = [
  { by: 'source', label: 'From', most: 2 },
  { by: 'country', label: 'Where', most: 2 },
  { by: 'page', label: 'Pages', most: 2 },
  { by: 'device', label: 'On', most: 3 },
];
const nameOf = (by: By, value: string) =>
  by === 'country' ? countryName(value) : by === 'device' ? deviceLabel(value) : value;
function LookOf({ by, value }: Kept) {
  if (by === 'source') return <DimIcon dim="source" value={value} size={15} />;
  if (by === 'country') return <Flag code={value} size={15} round />;
  if (by === 'device') return <DeviceIcon kind={value} size={15} />;
  return null;
}

/** One row: the busiest first, and the rest behind "+3". Pressing one keeps only those people on the globe. */
function ChipRow({
  row,
  chips,
  kept,
  onKeep,
}: {
  row: (typeof ROWS)[number];
  chips: Array<{ value: string; n: number }>;
  kept: Kept | null;
  onKeep: (k: Kept) => void;
}) {
  const [all, setAll] = useState(false);
  const open = all && chips.length > row.most;
  // The one that is kept is never hidden behind the "+3".
  const first = chips.slice(0, row.most);
  const on = kept?.by === row.by ? chips.find((c) => c.value === kept.value) : undefined;
  const list = open ? chips : on && !first.includes(on) ? [on, ...first.slice(0, row.most - 1)] : first;
  return (
    <div className="flex items-start gap-2">
      <span className="w-12 shrink-0 text-[15px] leading-7 text-muted">{row.label}</span>
      <div
        className={`flex min-w-0 flex-1 gap-1 ${open ? 'scroll-thin max-h-[132px] flex-wrap overflow-y-auto' : 'overflow-hidden'}`}
      >
        {list.map((c) => (
          <Chip
            key={c.value}
            by={row.by}
            value={c.value}
            n={c.n}
            on={c === on}
            onClick={() => onKeep({ by: row.by, value: c.value })}
          />
        ))}
        {chips.length > row.most && (
          <button
            type="button"
            onClick={() => setAll(!open)}
            aria-expanded={open}
            className="press inline-flex h-7 shrink-0 items-center rounded-[10px] px-2 text-[15px] text-muted hover:bg-hover hover:text-ink"
          >
            {open ? 'Less' : `+${chips.length - list.length}`}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * A long name ends in "…" before its number does: "United Arab Emir… 2". The biggest one, first, keeps its
 * name.
 */
function Chip({ by, value, n, on, onClick }: Kept & { n: number; on: boolean; onClick: () => void }) {
  const name = nameOf(by, value);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      title={on ? 'Show everybody again' : `Only ${name}`}
      className={`press inline-flex h-7 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2 text-[15px] text-ink-2 first:max-w-[65%] first:shrink-0 ${on ? 'bg-hover-strong shadow-[inset_0_0_0_1.5px_var(--ink)]' : 'bg-hover hover:bg-hover-strong'}`}
    >
      {by !== 'page' && (
        <span className="shrink-0">
          <LookOf by={by} value={value} />
        </span>
      )}
      <span
        className={`min-w-0 truncate ${by === 'page' ? 'font-mono' : ''} ${by === 'device' ? 'max-sm:sr-only' : ''}`}
      >
        {name}
      </span>
      <b className="tnum shrink-0 font-semibold text-ink">{n}</b>
    </button>
  );
}

/** What is kept on the globe: who they are, the page they are on, and everybody again. */
function KeptPill({ kept, n, onList, onClear }: { kept: Kept; n: number; onList: () => void; onClear: () => void }) {
  useApp();
  return (
    <div className="space-pill max-w-[calc(100vw-120px)] !gap-1 !px-1.5">
      <button
        type="button"
        onClick={onList}
        title="See who they are"
        className="press flex h-8 min-w-0 items-center gap-2 rounded-full px-2.5 hover:bg-hover"
      >
        <LookOf by={kept.by} value={kept.value} />
        <span className={`min-w-0 truncate ${kept.by === 'page' ? 'font-mono' : ''}`}>
          {nameOf(kept.by, kept.value)}
        </span>
        <span className="tnum font-semibold text-muted">{n}</span>
      </button>
      {kept.by === 'page' && (
        <button
          type="button"
          onClick={() => navigate({ view: 'watch', params: { page: kept.value } })}
          title="Where they click on this page, live"
          className="press flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 hover:bg-hover"
        >
          Watch <Icon name="arrowRight" size={14} />
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        aria-label="Everybody again"
        title="Everybody again"
        className="press grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

/** The one line of a full screen: how many are here, and for a few seconds who just landed, and where. */
const LANDED_MS = 6000;
function CalmWords({ n, landed }: { n: number; landed: FeedItem | null }) {
  const [who, setWho] = useState<FeedItem | null>(null);
  const first = useRef(landed);
  useEffect(() => {
    // Somebody who landed before the screen was opened is no news.
    if (!landed || landed === first.current) return;
    setWho(landed);
    const t = setTimeout(() => setWho(null), LANDED_MS);
    return () => clearTimeout(t);
  }, [landed]);
  return (
    <div className="calm-words" aria-live="polite">
      {who ? (
        <div key={who.id} className="landed">
          <FaceBadge seed={who.visitor} source={who.source} size={30} />
          <b className="font-semibold">{titleCase(who.name)}</b>
          {who.country && (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-white/75">
              <Flag code={who.country} size={16} round />
              <span className="truncate">{place(who.city, who.country)}</span>
            </span>
          )}
        </div>
      ) : (
        <div key="all">
          <LiveDot on={n > 0} />
          <span>
            <b className="tnum font-semibold">{compact(n)}</b> online now
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Alone with the Earth, the one way out shows for a moment, and again whenever the mouse moves or the screen
 * is touched.
 */
const LINGER_MS = 2400;
function Leave({ onClick }: { onClick: () => void }) {
  const [near, setNear] = useState(true);
  useEffect(() => {
    let t = setTimeout(() => setNear(false), LINGER_MS);
    const move = () => {
      setNear(true);
      clearTimeout(t);
      t = setTimeout(() => setNear(false), LINGER_MS);
    };
    const on = ['pointermove', 'pointerdown', 'keydown'] as const;
    for (const name of on) window.addEventListener(name, move);
    return () => {
      clearTimeout(t);
      for (const name of on) window.removeEventListener(name, move);
    };
  }, []);
  return (
    <div className={`calm-leave ${near ? '' : 'gone'}`}>
      <StageKey space icon="x" label="Leave (Esc)" onClick={onClick} />
    </div>
  );
}

function QuietState() {
  return (
    <div className="px-6 py-16 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-hover text-muted">
        <Icon name="globe" size={20} />
      </div>
      <p className="mt-3 text-sm text-muted">Nobody here right now. New visitors appear within seconds.</p>
    </div>
  );
}

function IntentMeter({ value }: { value: number }) {
  // Five little bars, like signal strength: how close this visit is to buying.
  const lit = Math.round(value / 20);
  return (
    <span
      className="inline-flex items-end gap-[2px]"
      title={`Buying intent ${value}/100`}
      aria-label={`Buying intent ${value} of 100`}
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className={`w-[3px] rounded-[1px] ${i < lit ? (value >= 60 ? 'bg-up-good' : 'bg-ink') : 'bg-line-strong'}`}
          style={{ height: 4 + i * 2.5 }}
        />
      ))}
    </span>
  );
}

function PersonRow({
  v,
  now,
  active,
  currency,
  onClick,
}: {
  v: LiveVisitor;
  now: number;
  active: boolean;
  currency: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={`press flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left ${active ? 'bg-hover' : 'hover:bg-hover'} ${v.state === 'idle' ? 'opacity-60' : ''}`}
      >
        <FaceBadge seed={v.id} source={v.source} size={36} paid={v.revenue > 0} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[16px] font-medium">{titleCase(v.name)}</span>
            {v.revenue > 0 && <span className="badge badge-money tnum">{money(v.revenue, currency)}</span>}
          </span>
          <span className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[15px] text-muted">
            <span className="shrink-0 truncate">{place(v.city, v.country)}</span>
            <span className="min-w-0 truncate font-mono text-[15px] text-ink-2">{v.path}</span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="tnum text-[15px] text-muted">{duration((now - v.startedAt) / 1000)}</span>
          <IntentMeter value={v.intent} />
        </span>
      </button>
    </li>
  );
}

function FeedRow({ f, now, fresh, onPick }: { f: FeedItem; now: number; fresh: boolean; onPick?: () => void }) {
  const g = FEED_GLYPH[f.kind];
  return (
    <li className={fresh ? 'feed-in' : ''}>
      <button
        type="button"
        disabled={!onPick}
        onClick={onPick}
        className="press flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left enabled:hover:bg-hover disabled:cursor-default"
      >
        <span className="relative">
          <FaceBadge seed={f.visitor} source={f.source} size={32} paid={f.kind === 'revenue'} />
          <span
            className={`absolute -left-1.5 -top-1.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-raised ${g.tone ?? 'text-ink-2'}`}
          >
            <Icon name={g.icon} size={10} strokeWidth={2.2} />
          </span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5 text-[15px]">
            <b className="max-w-[55%] shrink-0 truncate font-medium">{titleCase(f.name)}</b>
            <span className={`min-w-0 truncate ${f.kind === 'revenue' ? 'font-semibold text-money' : 'text-muted'}`}>
              {verb(f)}
              {f.kind === 'revenue' && f.amount ? ` ${money(f.amount, f.currency || 'USD')}` : ''}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            {f.path &&
            (f.kind === 'arrive' || f.kind === 'page' || (f.kind === 'event' && (f.event || f.label) === f.label)) ? (
              <PathChip path={f.path} className="max-w-[200px]" />
            ) : (
              <span className="truncate text-xs text-muted">
                {f.label.replace(/^clicked (your )?/i, '').replace(/^\([^)]*\)\s*/, '')}
              </span>
            )}
          </span>
        </span>
        <span className="tnum shrink-0 text-[15px] text-faint">{timeAgo(f.at, now)}</span>
      </button>
    </li>
  );
}

function PersonCard({
  v,
  now,
  currency,
  onClose,
}: {
  v: LiveVisitor;
  now: number;
  currency: string;
  onClose: () => void;
}) {
  const { isShare } = useApp();
  return (
    <div className="fade-in absolute bottom-[calc(16px+var(--dock))] left-4 right-4 z-10 max-w-[400px] rounded-[16px] bg-surface p-4 shadow-[var(--card-shadow),0_24px_60px_-30px_rgba(0,0,0,0.55)] sm:right-auto">
      <div className="flex items-start gap-3">
        <FaceBadge seed={v.id} source={v.source} size={48} paid={v.revenue > 0} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold">{titleCase(v.name)}</div>
          <div className="truncate text-[15px] text-muted">
            {place(v.city, v.country)} · {v.state === 'active' ? 'active now' : 'idle'}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="press grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
          aria-label="Close"
        >
          <Icon name="x" size={15} />
        </button>
      </div>

      <div className="mt-4 flex items-center gap-2 text-[15px]">
        <PathChip path={v.entry} className="max-w-[44%]" />
        {v.entry !== v.path && (
          <>
            <span className="text-faint">→</span>
            <span className="rounded-md bg-s1 px-1.5 py-0.5 font-mono text-[15px] text-on-s1">{v.path}</span>
          </>
        )}
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <Tile
          value={duration((now - v.startedAt) / 1000)}
          label={`${v.pageviews} ${v.pageviews === 1 ? 'page' : 'pages'}`}
        />
        <Tile value={`${v.intent}`} label="intent" extra={<IntentMeter value={v.intent} />} />
        <Tile
          value={
            v.revenue > 0
              ? money(v.revenue, currency, { compact: true })
              : v.value >= 1
                ? money(v.value, currency, { compact: true })
                : `< ${money(1, currency)}`
          }
          label={v.revenue > 0 ? 'paid' : 'likely worth'}
          good={v.revenue > 0}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-hover px-2 py-1">
          <DimIcon dim="source" value={v.source} size={13} />{' '}
          {v.channel === 'direct' && !v.linkId
            ? cameFrom({
                channel: v.channel,
                source: v.source,
                link_id: v.linkId,
                via: v.via,
                earlier: v.earlier,
                entry_path: v.entry,
              })
            : `${v.source || 'Direct'} · ${channelLabel(v.channel)}`}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-hover px-2 py-1">
          <DeviceIcon kind={v.device} size={13} /> {deviceLabel(v.device)}
        </span>
        {v.browser && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-hover px-2 py-1">
            <DimIcon dim="browser" value={v.browser} size={13} /> {v.browser}
          </span>
        )}
        {v.hesitating && <span className="rounded-full bg-warning/15 px-2 py-1 text-warning">hesitating</span>}
        {v.frustrated && <span className="rounded-full bg-hover px-2 py-1 text-down-bad">frustrated</span>}
      </div>
      <div className="mt-3 truncate text-[15px] text-faint">
        {v.last.label} · {timeAgo(v.last.at, now)}
      </div>
      <div className="mt-3 flex items-center gap-2">
        {!isShare && (
          <button
            type="button"
            onClick={() => openLive(v.id)}
            className="press inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-ink px-3 text-[16px] font-semibold text-page"
          >
            Their whole visit
          </button>
        )}
        <button
          type="button"
          onClick={() => navigate({ view: 'watch', params: { page: v.path } })}
          className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[10px] bg-hover px-3 text-[16px] font-medium hover:bg-hover-strong"
        >
          Watch this page
          <Icon name="arrowRight" size={14} />
        </button>
      </div>
    </div>
  );
}

function Tile({ value, label, extra, good }: { value: string; label: string; extra?: ReactNode; good?: boolean }) {
  return (
    <div className="rounded-xl bg-hover px-3 py-2">
      <div className="flex items-center justify-between gap-1">
        <span className={`num text-[20px] ${good ? 'text-money' : ''}`}>{value}</span>
        {extra}
      </div>
      <div className="mt-0.5 text-[15px] text-muted">{label}</div>
    </div>
  );
}

/** A day on the Earth in this long (and three times quicker on "Fast"). */
const REPLAY_MS = 75_000;
/** How long a visit's face stays on the planet, in the day's own time. */
const STAY_MS = 45 * 60_000;
/** The day's bars: one per quarter of an hour. */
const BARS = 96;
const DAY_MS = 24 * 3600_000;

/** The first index whose time is at or after t (points are sorted by time). */
function firstAt(pts: ReplayPoint[], t: number): number {
  let lo = 0,
    hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The globe in live mode (people), or replaying the last 24 hours: each visit pops up as a face where it
 * happened, the sun sweeps across the planet as the day goes by, and a bar of the day's visits is the clock
 * you can drag.
 */
function GlobeArea({
  mode,
  people,
  selected,
  onSelect,
  globeRef,
  initial,
  byCountry,
  aside,
  calm,
  card,
  onLean,
}: {
  aside: boolean;
  calm: boolean;
  card: boolean;
  onLean: (leaned: boolean) => void;
  mode: 'live' | 'replay';
  people: LiveVisitor[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  globeRef: React.RefObject<LiveGlobeHandle | null>;
  initial?: { lat: number; lon: number };
  byCountry: Map<string, number>;
}) {
  const { base, site } = useApp();
  const replay = useData<{ hours: number; points: ReplayPoint[] }>(
    mode === 'replay' ? `${base}/live/replay?hours=24` : null,
  );
  const pts = useMemo(
    () => (replay.data?.points ?? []).filter((p) => p.lat !== null && p.lon !== null).sort((a, b) => a.t - b.t),
    [replay.data],
  );
  // The day being replayed ends when it was loaded.
  const end = useMemo(() => Date.now(), [replay.data]);
  const start = end - DAY_MS;
  const [head, setHead] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [fast, setFast] = useState(false);
  const headRef = useRef(head);
  headRef.current = head;

  // Opening the replay plays the day from the start.
  useEffect(() => {
    if (mode !== 'replay' || !replay.data) return;
    setHead(0);
    setPlaying(true);
  }, [mode, replay.data]);
  // Back to now: the real sun again.
  useEffect(() => {
    if (mode === 'live') globeRef.current?.sunAt(null);
  }, [mode, globeRef]);

  // The clock.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = 0;
    const step = (t: number) => {
      const dt = last ? Math.min(64, t - last) : 0;
      last = t;
      const next = Math.min(1, headRef.current + dt / (fast ? REPLAY_MS / 3 : REPLAY_MS));
      setHead(next);
      if (next >= 1) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, fast]);

  const cut = start + head * DAY_MS;
  const from = firstAt(pts, cut - STAY_MS);
  const to = firstAt(pts, cut + 1);
  // Only the faces that changed are touched: the list keeps its identity while nobody arrives or leaves.
  const faces = useMemo<GlobeVisitor[]>(
    () =>
      mode === 'replay'
        ? pts.slice(Math.max(from, to - 60), to).map((p) => ({
            id: `${p.f ?? p.hue}:${p.t}`,
            face: p.f ?? `${p.hue}:${p.t}`,
            lat: p.lat!,
            lon: p.lon!,
            country: p.country,
            source: p.source,
            state: 'past',
            revenue: p.revenue,
            name: p.name || p.city || countryName(p.country),
            path: '',
          }))
        : [],
    [mode, pts, from, to],
  );

  // New arrivals while playing get a ring; a payment floats its amount. The sun follows the replayed time.
  const seen = useRef(0);
  const sunTick = useRef(0);
  useEffect(() => {
    if (mode !== 'replay') return;
    if (playing && to > seen.current) {
      for (const p of pts.slice(Math.max(seen.current, to - 6), to))
        globeRef.current?.ripple(
          p.lat!,
          p.lon!,
          p.revenue > 0 ? 'money' : 'arrive',
          p.revenue > 0 ? `+${money(p.revenue, site.currency)}` : undefined,
        );
    }
    seen.current = to;
  }, [mode, playing, to, pts, globeRef, site.currency]);
  useEffect(() => {
    if (mode !== 'replay') return;
    const now = performance.now();
    if (playing && now - sunTick.current < 90) return;
    sunTick.current = now;
    globeRef.current?.sunAt(cut);
  }, [mode, cut, playing, globeRef]);

  const bars = useMemo(() => {
    const b = new Array<number>(BARS).fill(0);
    for (const p of pts) {
      const i = Math.floor(((p.t - start) / DAY_MS) * BARS);
      if (i >= 0 && i < BARS) b[i]! += 1;
    }
    return b;
  }, [pts, start]);
  const sofar = to - firstAt(pts, start);
  const bought = useMemo(() => pts.slice(0, to).filter((p) => p.revenue > 0 && p.t >= start).length, [pts, to, start]);

  return (
    <>
      <LiveGlobe
        ref={globeRef}
        visitors={mode === 'live' ? people : faces}
        selected={selected}
        onSelect={onSelect}
        dots={null}
        countries={mode === 'live' ? byCountry : new Map()}
        initial={initial}
        aside={aside}
        calm={calm}
        card={card || mode === 'replay'}
        onLean={onLean}
      />
      {mode === 'replay' && (
        <ReplayBar
          bars={bars}
          head={head}
          start={start}
          tz={site.timezone}
          playing={playing}
          fast={fast}
          visits={sofar}
          bought={bought}
          loading={replay.loading && !replay.data}
          empty={Boolean(replay.data && !pts.length)}
          onPlay={() => {
            if (head >= 1) setHead(0);
            setPlaying(!playing);
          }}
          onFast={() => setFast(!fast)}
          onScrub={(h) => {
            setPlaying(false);
            setHead(h);
          }}
        />
      )}
    </>
  );
}

const hourFmt = (tz: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: tz });
const clockFmt = (tz: string) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz });

/** The replay's clock: play, the day's visits as bars you can drag through, the time, and how many so far. */
function ReplayBar({
  bars,
  head,
  start,
  tz,
  playing,
  fast,
  visits,
  bought,
  loading,
  empty,
  onPlay,
  onFast,
  onScrub,
}: {
  bars: number[];
  head: number;
  start: number;
  tz: string;
  playing: boolean;
  fast: boolean;
  visits: number;
  bought: number;
  loading: boolean;
  empty: boolean;
  onPlay: () => void;
  onFast: () => void;
  onScrub: (h: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const max = Math.max(1, ...bars);
  const at = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width));
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const hour = hourFmt(tz);
  return (
    <div className="absolute bottom-[calc(16px+var(--dock))] left-1/2 z-10 w-[min(680px,calc(100%-24px))] -translate-x-1/2 rounded-[20px] bg-surface p-3.5 shadow-[var(--card-shadow),0_24px_60px_-30px_rgba(0,0,0,0.6)] sm:p-4">
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={onPlay}
          className="btn-ink grid h-12 w-12 shrink-0 place-items-center rounded-full"
          aria-label={playing ? 'Pause' : head >= 1 ? 'Play the day again' : 'Play'}
        >
          <Icon name={playing ? 'pause' : head >= 1 ? 'refresh' : 'play'} size={18} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="tnum shrink-0 text-[20px] font-semibold tracking-[-0.01em]">
              {head >= 1 ? 'Now' : clockFmt(tz).format(start + head * DAY_MS)}
            </span>
            <span className="min-w-0 truncate text-[15px] text-muted">
              <b className="tnum text-[17px] text-ink">{compact(visits)}</b> visits
              {bought > 0 && (
                <>
                  {' '}
                  · <b className="tnum text-[17px] text-ink">{bought}</b> bought
                </>
              )}
            </span>
          </div>
          <div
            ref={track}
            role="slider"
            tabIndex={0}
            aria-label="Time of day"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(head * 100)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              onScrub(at(e.clientX));
            }}
            onPointerMove={(e) => {
              if (e.buttons) onScrub(at(e.clientX));
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') onScrub(Math.max(0, head - 1 / BARS));
              if (e.key === 'ArrowRight') onScrub(Math.min(1, head + 1 / BARS));
            }}
            className="relative mt-2 flex h-10 cursor-pointer touch-none items-end gap-[2px] outline-none"
          >
            {bars.map((n, i) => (
              <span
                key={i}
                className={`min-w-0 flex-1 rounded-[2px] transition-colors duration-150 ${(i + 1) / BARS <= head ? 'bg-ink' : 'bg-[var(--axis)]'}`}
                style={{ height: `${Math.max(6, (n / max) * 100)}%`, opacity: n ? 1 : 0.5 }}
              />
            ))}
            <span
              className="pointer-events-none absolute -bottom-1 -top-1 w-[2px] rounded-full bg-ink"
              style={{ left: `calc(${head * 100}% - 1px)` }}
            />
          </div>
          <div className="mt-1.5 flex justify-between text-[15px] text-muted">
            {ticks.map((k) => (
              <span key={k} className="tnum">
                {k === 1 ? 'Now' : hour.format(start + k * DAY_MS)}
              </span>
            ))}
          </div>
          {loading && <div className="mt-1 text-[15px] text-muted">Loading the day…</div>}
          {empty && <div className="mt-1 text-[15px] text-muted">No visits with a place in the last 24 hours.</div>}
        </div>
        <button
          type="button"
          onClick={onFast}
          aria-pressed={fast}
          title={fast ? 'Back to calm speed' : 'Three times faster'}
          className={`key key-sm shrink-0 px-2.5 text-[15px] font-semibold ${fast ? 'is-on' : ''}`}
        >
          {fast ? '3×' : '1×'}
        </button>
      </div>
    </div>
  );
}
