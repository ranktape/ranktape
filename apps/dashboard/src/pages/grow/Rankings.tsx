import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { RankRow, Rankings } from '@ranktape/engine/rankings';
import { rankHasWork, rankPrompt } from '@ranktape/engine/rankwords';
import { ApiError, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { Ladder } from '../../components/Ladder';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { Panes, showPane } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { IconButton, InfoTip, LiveDot, Seg, Spinner } from '../../components/ui';
import { useApp } from '../../context';
import { plural, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { runnable } from './pagesAsk';
import { RunCard } from './Run';
import { CopyPrompt, useCli, useNow } from './shared';
import { BTN, BTN_ICON, BTN_QUIET, pageName, plainSource } from './trafficKit';
import type { GoogleLook } from './trafficTypes';

/**
 * Rankings: where the site stands for each search it follows, and who else is there. A search is looked up
 * the moment it is followed (server grow/bought.ts lookAtOnce) and every week after that; until the first
 * look is in, Google's own average for it stands there, said as that. On a server with no bought data the
 * owner's AI looks instead, with a run. All places stand on one shelf: ten slots of a first page, and what is
 * past it.
 */

type RankingsData = Rankings & {
  placesAre: string;
  /** this server looks by itself */
  itself: boolean;
  /** being looked up this moment */
  looking: string[];
  /** Google's own average for the followed searches nobody looked up yet */
  waitingGoogle: Record<string, { position: number; impressions: number }>;
  /** what they could follow next */
  ideas: string[];
};

type Lens = 'all' | 'in' | 'out' | 'moved';
const LENSES: Array<[Lens, string, string]> = [
  ['all', 'All', 'All'],
  ['in', '1–10', 'In the first ten'],
  ['out', '11+', 'Not in the first ten'],
  ['moved', '±', 'Moved since the look before'],
];

/** What changed since the look before, in a sentence. */
function movedSince(r: Pick<RankRow, 'place' | 'was'>): string {
  if (r.was === undefined) return '';
  if (r.place !== null && r.was === null) return 'New in the first ten: it was not among them at the look before.';
  if (r.place === null && r.was !== null)
    return `It was at place ${r.was} at the look before, and is not in the first ten now.`;
  if (r.place === null || r.was === null) return 'Not in the first ten at the look before either.';
  return r.place === r.was
    ? `Place ${r.place}, the same as at the look before.`
    : `${r.place < r.was ? 'Up' : 'Down'} from place ${r.was} at the look before.`;
}

/** The same as a sign: places won or lost, and a word for one that came into the first ten or fell out of it. */
function Move({ r }: { r: Pick<RankRow, 'place' | 'was'> }) {
  if (r.was === undefined || (r.place === null && r.was === null)) return null;
  if (r.was === null) return <span className="badge badge-good">New</span>;
  if (r.place === null) return <span className="badge badge-bad">Out</span>;
  return r.place === r.was ? null : <Sign now={r.was} before={r.place} as={r.was - r.place} />;
}

/** Where a search stood at each look. The top is place 1; the bottom is "not in the first ten". */
function PlaceLine({ looks }: { looks: RankRow['looks'] }) {
  const W = 96;
  const H = 28;
  // One look is a point, and a site that was never among the ten has no line: there is nothing to draw.
  if (looks.length < 2 || looks.every((l) => l.place === null))
    return <span className="block" style={{ width: W, height: H }} aria-hidden />;
  const pts = looks.slice(-24);
  const y = (p: number | null) => 3 + (((p ?? 11) - 1) / 10) * (H - 6);
  const x = (i: number) => 3 + (i / (pts.length - 1)) * (W - 6);
  const say = (p: number | null) => (p === null ? 'not in the first ten' : `place ${p}`);
  const last = pts[pts.length - 1]!;
  return (
    <svg
      width={W}
      height={H}
      role="img"
      aria-label={`From ${say(pts[0]!.place)} to ${say(last.place)}, over ${pts.length} looks`}
    >
      <path
        d={pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.place).toFixed(1)}`).join('')}
        fill="none"
        stroke="var(--d1)"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={x(pts.length - 1)} cy={y(last.place)} r={2.5} fill="var(--d1)" />
    </svg>
  );
}

const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** A row opened: what moved, the first ten as they came, Google's own number beside it, and what to do. */
function Opened({
  r,
  domain,
  cli,
  canEdit,
  onFollow,
  onLook,
}: {
  r: RankRow;
  domain: string;
  cli: string;
  canEdit: boolean;
  onFollow: (query: string, remove: boolean) => void;
  onLook?: (query: string) => Promise<void>;
}) {
  const [looking, setLooking] = useState(false);
  const said = movedSince(r);
  const ask = rankHasWork(r) ? runnable(rankPrompt(domain, r), cli) : '';
  return (
    <div className="fade-in px-2.5 pb-5 pt-1 sm:pl-[48px]">
      <ol className="max-w-[760px]">
        {r.top.map((t) => (
          <li key={t.place} className="flex min-h-9 items-center gap-2.5">
            <span className="tnum w-5 shrink-0 text-right text-[15px] text-muted">{t.place}</span>
            <SiteIcon domain={t.host} size={18} />
            <span
              className={`shrink-0 truncate text-[16px] max-sm:max-w-[45%] ${t.you ? 'font-semibold' : ''}`}
              title={t.competitor ? `${t.competitor}, a competitor` : undefined}
            >
              {t.you ? 'You' : t.host}
            </span>
            {t.competitor && <Icon name="user" size={15} className="shrink-0 text-muted" aria-label="A competitor" />}
            {isWeb(t.url) ? (
              <a
                href={t.url}
                target="_blank"
                rel="noreferrer noopener"
                className="min-w-0 truncate text-[15px] text-muted hover:text-ink"
              >
                {t.title || t.url}
              </a>
            ) : (
              <span className="min-w-0 truncate text-[15px] text-muted">{t.title}</span>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-muted">
        {said} Looked up {timeAgo(r.at)} in {plainSource(r.engine)}
        {r.looks.length > 1 ? `, ${r.looks.length} looks` : ''}.
        {r.google
          ? ` Google's own average: ${r.google.position}, shown ${plural(r.google.impressions, 'time')} in 28 days.`
          : ''}
      </p>
      {canEdit && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {ask && <CopyPrompt text={ask} id={`rank:${r.query}`} label="Give it to my AI" className={BTN} />}
          <button
            type="button"
            title={r.followed ? undefined : 'A search you follow is looked up first at every run'}
            onClick={() => onFollow(r.query, r.followed)}
            className={BTN_QUIET}
          >
            {r.followed ? 'Stop following' : 'Follow'}
          </button>
          {onLook && (
            <button
              type="button"
              disabled={looking}
              aria-label="Check Google now"
              title="Check Google now"
              onClick={() => {
                setLooking(true);
                void onLook(r.query).finally(() => setLooking(false));
              }}
              className={BTN_ICON}
            >
              {looking ? <Spinner /> : <Icon name="refresh" size={18} />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** One press or a few letters, and it is followed: its place comes in seconds. */
function Follow({ onFollow }: { onFollow: (query: string, remove: boolean) => void }) {
  const [text, setText] = useState('');
  return (
    <form
      className="flex h-11 min-w-0 items-center gap-2 rounded-full bg-[var(--sunken)] pl-4 pr-1.5 focus-within:shadow-[0_0_0_2px_var(--ink)] max-sm:w-full sm:ml-auto sm:w-[300px]"
      onSubmit={(e) => {
        e.preventDefault();
        const q = text.trim();
        if (!q) return;
        onFollow(q, false);
        setText('');
      }}
    >
      <input
        aria-label="A search to follow"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={120}
        placeholder="Follow a search"
        enterKeyHint="go"
        className="bare-input h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted"
      />
      <button
        type="submit"
        disabled={!text.trim()}
        aria-label="Follow"
        title="Follow"
        className="press grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ink text-page disabled:opacity-25"
      >
        <Icon name="plus" size={17} strokeWidth={2.4} />
      </button>
    </form>
  );
}

const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
/**
 * Every search as one square on the slot it holds: page one is the ten on the left, and the first three are
 * darker.
 */
function Shelf({ rows, open, onOpen }: { rows: RankRow[]; open: string | null; onOpen: (query: string) => void }) {
  const on = (p: number | null) => rows.filter((r) => r.place === p);
  const slot = (list: RankRow[], label: string, tone: string) => (
    <div key={label} className="shelf-slot">
      <div className="shelf-pile">
        {list.slice(0, 24).map((r) => (
          <button
            key={r.query}
            type="button"
            onClick={() => onOpen(r.query)}
            aria-pressed={open === r.query}
            title={r.query}
            aria-label={`${r.query}: ${r.place === null ? 'not in the first ten' : `place ${r.place}`}`}
            className={`shelf-one ${tone}`}
          />
        ))}
      </div>
      <span className="tnum">{label}</span>
    </div>
  );
  return (
    <div className="shelf" role="group" aria-label="Your searches by place">
      {SLOTS.map((n) => slot(on(n), String(n), n <= 3 ? 'top' : 'in'))}
      {slot(on(null), '11+', 'out')}
    </div>
  );
}

function Summary({
  d,
  canEdit,
  open,
  onOpen,
}: {
  d: RankingsData;
  canEdit: boolean;
  open: string | null;
  onOpen: (query: string) => void;
}) {
  if (!d.looked) {
    return (
      <section className="card rise flex flex-wrap items-center justify-between gap-x-16 gap-y-6 p-4 sm:p-6">
        <div className="max-w-xl">
          <h2 className="text-[24px] font-semibold leading-tight tracking-[-0.025em]">Where do you stand?</h2>
          <p className="mt-1.5 text-[16px] text-muted">
            {!canEdit
              ? 'Nobody has looked yet.'
              : d.itself
                ? 'Follow a search. Its place on Google is here in seconds.'
                : 'Press Run. Your AI searches the way a customer would.'}
          </p>
        </div>
        <Ladder className="sm:mr-6" />
      </section>
    );
  }
  return (
    <section
      className="card rise grid grid-cols-1 gap-x-10 gap-y-3 p-4 sm:p-6 lg:grid-cols-[auto_minmax(0,1fr)]"
      aria-label="On page one"
    >
      <div className="flex flex-col justify-between">
        <header className="flex h-9 items-center gap-1">
          <h2 className="card-h">On page one</h2>
          <InfoTip>{d.placesAre}</InfoTip>
        </header>
        <div className="stand !mb-1">
          <span className="stand-now">
            <span className="num">
              {d.inTen.toLocaleString('en-US')}
              <span className="text-faint">/{d.looked.toLocaleString('en-US')}</span>
            </span>
            {d.up > 0 && (
              <Sign
                now={1}
                before={0}
                as={d.up}
                than={`${d.up === 1 ? 'search' : 'searches'} moved up since the look before`}
              />
            )}
            {d.down > 0 && (
              <Sign
                now={0}
                before={1}
                as={-d.down}
                than={`${d.down === 1 ? 'search' : 'searches'} moved down since the look before`}
              />
            )}
          </span>
        </div>
      </div>
      <Shelf rows={d.rows} open={open} onOpen={onOpen} />
    </section>
  );
}

/** A followed search, looked up already or on its way: then Google's own average stands there, said as that. */
type Line = { q: string; r?: RankRow };

function Searches({
  d,
  canEdit,
  open,
  setOpen,
  onFollow,
  onLook,
}: {
  d: RankingsData;
  canEdit: boolean;
  open: string | null;
  setOpen: (query: string | null) => void;
  onFollow: (query: string, remove: boolean) => void;
  onLook: (query: string) => Promise<void>;
}) {
  const { site } = useApp();
  const cli = useCli();
  const [lens, setLens] = useState<Lens>('all');
  const rows = useMemo(
    () =>
      d.rows.filter((r) =>
        lens === 'in' ? r.place !== null : lens === 'out' ? r.place === null : lens === 'moved' ? r.moved !== 0 : true,
      ),
    [d.rows, lens],
  );
  if (!d.rows.length && !d.waiting.length && !canEdit) return null;
  const lines: Line[] = [
    ...(lens === 'all' ? d.waiting.map((q) => ({ q })) : []),
    ...rows.map((r) => ({ q: r.query, r })),
  ];
  const average = (q: string) => d.waitingGoogle[q.toLowerCase()];
  const looking = (q: string) => d.looking.includes(q.toLowerCase());
  return (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="Searches">
      <header className="mb-2 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2.5">
        <h2 className="card-h">Searches</h2>
        {d.rows.length > 6 && (
          <Seg role="tablist" aria-label="Which searches">
            {LENSES.map(([id, label, name]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={lens === id}
                aria-label={name}
                title={name}
                onClick={() => setLens(id)}
              >
                {label}
              </button>
            ))}
          </Seg>
        )}
        {canEdit && <Follow onFollow={onFollow} />}
      </header>
      <Lines
        rows={lines}
        id={(l) => l.q}
        first={15}
        icon={({ q, r }) =>
          r ? (
            <span
              className={`num text-[20px] ${r.place === null ? 'text-faint' : ''}`}
              aria-label={r.place === null ? 'Not in the first ten' : `Place ${r.place}`}
            >
              {r.place ?? '–'}
            </span>
          ) : looking(q) ? (
            <LiveDot />
          ) : (
            <span className="num text-[20px] text-faint" title="Google's average over 28 days, until the first look">
              {average(q) ? Math.round(average(q)!.position) : '–'}
            </span>
          )
        }
        name={(l) => <span id={`rank-${l.q}`}>{l.q}</span>}
        note={({ q, r }) =>
          r
            ? r.place === null
              ? undefined
              : r.page
                ? pageName(r.page)
                : undefined
            : looking(q)
              ? 'Looking now'
              : d.itself
                ? 'On its way'
                : 'At the next run'
        }
        title={({ r }) => (r ? movedSince(r) || undefined : undefined)}
        cols={[
          { key: 'line', w: 96, phone: 0, get: ({ r }) => r && <PlaceLine looks={r.looks} /> },
          { key: 'move', w: 56, get: ({ r }) => r && <Move r={r} /> },
        ]}
        side={({ q, r }) =>
          !r && canEdit ? (
            <IconButton icon="x" label={`Stop following ${q}`} onClick={() => onFollow(q, true)} />
          ) : undefined
        }
        onOpen={({ q, r }) => r && setOpen(open === q ? null : q)}
        isOpen={(l) => open === l.q}
        body={({ r }) =>
          r && (
            <Opened
              r={r}
              domain={site.domain}
              cli={cli}
              canEdit={canEdit}
              onFollow={onFollow}
              onLook={d.itself ? onLook : undefined}
            />
          )
        }
        empty={lens === 'all' ? 'Follow your first search.' : 'None.'}
      />
      {canEdit && lens === 'all' && d.ideas.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2 px-2">
          {d.ideas.slice(0, 3).map((i) => (
            <button
              key={i}
              type="button"
              onClick={() => onFollow(i, false)}
              title={`Follow “${i}”`}
              className="press inline-flex h-9 max-w-full items-center gap-2 rounded-full bg-[var(--sunken)] px-3.5 text-[15px] text-ink-2 hover:text-ink"
            >
              <Icon name="plus" size={13} className="shrink-0 text-muted" /> <span className="truncate">{i}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Met({ d }: { d: RankingsData }) {
  return (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 2 } as CSSProperties} aria-label="Who you meet most">
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Who you meet most</h2>
        <InfoTip>
          In how many of your {plural(d.looked, 'search', 'searches')} each site is in the first ten, and in how many it
          stands above you.
        </InfoTip>
      </header>
      <Lines
        rows={d.met}
        id={(m) => m.host}
        first={8}
        icon={(m) => <SiteIcon domain={m.host} size={22} />}
        name={(m) => m.host}
        note={(m) => (m.name ? `${m.name}, a competitor` : undefined)}
        bar={(m) => (m.searches / Math.max(1, d.looked)) * 100}
        cols={[
          { key: 'met', head: 'Searches', w: 80, phone: 40, get: (m) => m.searches.toLocaleString('en-US') },
          {
            key: 'ahead',
            head: 'Above you',
            w: 84,
            phone: 52,
            strong: true,
            get: (m) => m.ahead.toLocaleString('en-US'),
            title: () => 'Searches where it stands above you',
          },
        ]}
      />
    </section>
  );
}

export function RankingsTab() {
  const { base, canEdit, isDemo, isShare } = useApp();
  const q = useData<RankingsData>(`${base}/grow/rankings`);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  useNow(30_000);

  // Each result that arrives says so on the live line: the page asks again a moment later.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (!m.type.startsWith('traffic')) return;
    clearTimeout(soon.current);
    soon.current = setTimeout(() => reload.current(), 300);
  });

  const follow = async (query: string, remove: boolean) => {
    try {
      await send('POST', `${base}/grow/traffic/track`, { keywords: [query], remove });
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  const lookNow = async (query: string) => {
    try {
      const r = await send<GoogleLook>('POST', `${base}/grow/traffic/google`, { query });
      toast(
        r.place === null
          ? `Not in Google's first ten for "${r.search}".`
          : `Place ${r.place} on Google for "${r.search}".`,
        r.place === null ? 'info' : 'good',
      );
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  const [open, setOpen] = useState<string | null>(null);
  const d = q.data;
  // While one is being looked up the page asks again by itself, should the news of it be missed.
  const looking = Boolean(d?.looking.length);
  useEffect(() => {
    if (!looking) return;
    const t = setInterval(() => reload.current(), 4_000);
    return () => clearInterval(t);
  }, [looking]);
  const show = (query: string) => {
    setOpen(open === query ? null : query);
    if (open === query) return;
    const row = () => document.getElementById(`rank-${query}`);
    setTimeout(() => showPane(row()), 0);
    setTimeout(() => row()?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  };
  if (!d) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return (
      <section className="card p-4 sm:p-6" aria-busy="true">
        <div className="h-14 w-24 rounded-2xl bg-[var(--s1-bar)] motion-safe:animate-pulse sm:h-[88px] sm:w-36" />
        <div className="mt-3 h-6 w-52 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
      </section>
    );
  }
  const can = canEdit && !isDemo && !isShare;
  return (
    <div className="space-y-4">
      {!d.itself && <RunCard slim />}
      <Panes
        id="rankings"
        panes={[
          {
            key: 'places',
            label: 'Places',
            icon: 'goals',
            body: (
              <>
                <Summary d={d} canEdit={can} open={open} onOpen={show} />
                <Searches
                  d={d}
                  canEdit={can}
                  open={open}
                  setOpen={setOpen}
                  onFollow={(query, remove) => void follow(query, remove)}
                  onLook={lookNow}
                />
              </>
            ),
          },
          d.met.length > 0 && { key: 'met', label: 'Who you meet', icon: 'visitors', body: <Met d={d} /> },
        ]}
      />
    </div>
  );
}
