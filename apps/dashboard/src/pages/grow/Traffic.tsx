import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ApiError, getJSON, send, toast, useData, type Point } from '../../api';
import { columnsOf } from '../../columns';
import { useLiveEvent } from '../../live';
import { useApp } from '../../context';
import { compact, timeAgo } from '../../format';
import { usePhone } from '../../media';
import { Columns } from '../../components/Columns';
import { GoogleMark } from '../../components/GoogleMark';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { AppLogo } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { Cell } from '../../components/standing';
import { SourceLogo } from '../../components/sources';
import { PageTools } from '../../components/nav';
import { InfoTip, LiveDot, Spinner } from '../../components/ui';
import { CopyPrompt } from './shared';
import { CitePart } from './TrafficCite';
import { KeywordsPart } from './TrafficKeywords';
import { AiPart } from './AiAnswers';
import { OutsidePart, useItems } from './TrafficOutside';
import { PageRows } from './TrafficPages';
import { NoGoogle } from './NoGoogle';
import { SearchesPart } from './TrafficSearches';
import { BTN, BTN_ICON, BTN_QUIET, BTN_SOFT, pageName, useWidth } from './trafficKit';
import type { Report } from './types';
import type { DayRow, Mover, RungId, Today, TodayRead, TodayVisit, TrafficJob, TrafficView } from './trafficTypes';

/**
 * Traffic: what's really happening with this site in search, and the next move. Pictures and numbers first.
 * Words only when you open something.
 */

type Part = 'week' | 'keywords' | 'searches' | 'outside' | 'ai';

const dayLabel = (d: string, withYear = false) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(withYear ? { year: 'numeric' } : {}),
  });

// Google, four weeks against the four before

const WEEKS4 = 28;
type Seen = 'shown' | 'clicks';

/**
 * What Google did with the site: how often it was shown and clicked, each day held against the same weekday
 * four weeks before.
 */
function OnGoogle({ v, tools }: { v: TrafficView; tools?: ReactNode }) {
  const { days, totalClicks, strangerClicks, sub } = v.signal;
  const phone = usePhone();
  const [at, setAt] = useState<Seen>('shown');
  const now = days.slice(-WEEKS4);
  const then = days.slice(-2 * WEEKS4, -WEEKS4);
  const made = useMemo(() => {
    const points = (rows: DayRow[]) =>
      rows.map((d) => ({
        bucket: d.date,
        visitors: 0,
        revenue: 0,
        pageviews: at === 'shown' ? d.impressions : d.clicks,
      }));
    const held = then.length === WEEKS4 ? points(then) : undefined;
    return columnsOf(points(now) as Point[], held as Point[] | undefined, 'day', 'pageviews');
  }, [days, at]);
  if (!now.length) return null;
  const sum = (rows: DayRow[], of: (d: DayRow) => number) => rows.reduce((t, d) => t + of(d), 0);
  const both = (of: (d: DayRow) => number) => ({
    n: sum(now, of),
    before: then.length === WEEKS4 ? sum(then, of) : null,
  });
  /** Google's average place, each day weighed by how often it showed the site */
  const place = (rows: DayRow[]) => {
    const shown = sum(rows, (d) => (d.position ? d.impressions : 0));
    return shown ? sum(rows, (d) => d.position * d.impressions) / shown : null;
  };
  const [p, was] = [place(now), then.length === WEEKS4 ? place(then) : null];
  const strangers = Math.min(strangerClicks, totalClicks);
  return (
    <section className="card rise p-4 sm:p-6" aria-label="On Google">
      <header className="mb-3 flex h-9 items-center gap-2">
        <GoogleMark size={18} />
        <h2 className="card-h">28 days</h2>
        {v.fall && (
          <span
            className="badge badge-bad max-sm:order-last sm:ml-auto"
            title="Pages that stopped being shown, all about the same day"
          >
            {v.fall.lost.length >= 3 ? `${v.fall.lost.length} pages gone` : 'The fall'} · {dayLabel(v.fall.date)}
          </span>
        )}
        {tools && <span className="ml-auto flex items-center">{tools}</span>}
      </header>
      <div className="platforms four" aria-label="Google, 28 days">
        <Cell
          name="Shown"
          icon={<Icon name="eye" size={18} />}
          {...both((d) => d.impressions)}
          pressed={at === 'shown'}
          onOpen={() => setAt('shown')}
        />
        <Cell
          name="Clicks"
          icon={<Icon name="click" size={18} />}
          {...both((d) => d.clicks)}
          pressed={at === 'clicks'}
          onOpen={() => setAt('clicks')}
        />
        <Cell
          name={phone ? 'New' : 'New people'}
          icon={<Icon name="user" size={18} />}
          value={totalClicks ? `${strangers.toLocaleString('en-US')}${strangers ? '+' : ''}` : '–'}
          sign={<></>}
          title={`Clicks from people who didn't type your name${sub ? `. ${sub}` : ''}`}
        />
        <Cell
          name="Place"
          icon={<Icon name="goals" size={18} />}
          value={p === null ? '–' : p.toFixed(1)}
          sign={
            p !== null && was !== null ? (
              <Sign
                now={was}
                before={p}
                as={Math.round((was - p) * 10) / 10}
                sure={Math.abs(was - p) >= 0.5}
                than="places, against the 28 days before"
              />
            ) : (
              <></>
            )
          }
          title="Your average place on Google"
        />
      </div>
      {days.length > 1 && (
        <div className="mt-4">
          <Columns
            columns={made.columns}
            each={made.each}
            height={phone ? 190 : 236}
            format={compact}
            name={at === 'shown' ? 'Times Google showed the site each day' : 'Clicks from Google each day'}
            than="four weeks before"
          />
        </div>
      )}
    </section>
  );
}

// where pages stop

const STOP: Record<RungId, string> = {
  // Without Google's own word on a page, "not listed" would be a guess: each row says which it is.
  have: "not listed by Google, or we can't tell",
  listed: 'listed, not shown',
  shown: 'shown, no stranger clicks',
  clicked: 'clicked, no visit seen',
  visited: 'visited, no sale',
  bought: 'made a sale',
};

/** One shape from left to right: how many pages reach each step. It narrows where pages stop. */
function FunnelShape({ counts, width, height }: { counts: Array<number | null>; width: number; height: number }) {
  const n = counts.length;
  const cw = width / n;
  const max = Math.max(...counts.map((c) => c ?? 0), 1);
  const mid = height / 2;
  const half = counts.map((c) => (c ? Math.max(1.5, (c / max) * mid) : 0.75));
  let d = `M0 ${mid - half[0]!}`;
  for (let i = 0; i < n; i++) {
    const from = (i + 0.7) * cw;
    d += `L${from} ${mid - half[i]!}`;
    if (i < n - 1) {
      const to = (i + 1) * cw;
      const c = (from + to) / 2;
      d += `C${c} ${mid - half[i]!} ${c} ${mid - half[i + 1]!} ${to} ${mid - half[i + 1]!}`;
    }
  }
  d += `L${width} ${mid - half[n - 1]!}L${width} ${mid + half[n - 1]!}`;
  for (let i = n - 1; i >= 0; i--) {
    d += `L${i * cw} ${mid + half[i]!}`;
    if (i > 0) {
      const from = i * cw;
      const to = (i - 0.3) * cw;
      const c = (from + to) / 2;
      d += `C${c} ${mid + half[i]!} ${c} ${mid + half[i - 1]!} ${to} ${mid + half[i - 1]!}`;
    }
  }
  return (
    <svg width={width} height={height} aria-hidden className="t-reveal pointer-events-none absolute bottom-3 left-0">
      <path d={`${d}Z`} fill="var(--d1)" fillOpacity={0.16} stroke="var(--d1)" strokeWidth={2} strokeLinejoin="round" />
    </svg>
  );
}

function Funnel({ v, canEdit }: { v: TrafficView; canEdit: boolean }) {
  const { rungs, rows } = v.ladder;
  const [ref, width] = useWidth<HTMLDivElement>();
  const [open, setOpen] = useState<RungId | null>(null);
  const stopped = useMemo(() => (open ? rows.filter((r) => r.rung === open) : []), [open, rows]);
  const max = Math.max(...rungs.map((r) => r.count ?? 0), 1);
  const small = width < 560;
  const H = 64;
  const anything = rungs.some((r) => r.count);
  if (!anything) return null;
  return (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties}>
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Where pages stop</h2>
        {v.pagePlan && v.pagePlan.total > 0 && <InfoTip>{v.pagePlan.headline}</InfoTip>}
      </header>
      <div ref={ref} className="relative mt-3">
        {small ? (
          <ul>
            {rungs.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  aria-expanded={open === r.id}
                  title={r.note}
                  onClick={() => setOpen(open === r.id ? null : r.id)}
                  className={`press -mx-2 grid w-[calc(100%+1rem)] grid-cols-[46px_90px_minmax(0,1fr)] items-center gap-2 rounded-xl px-2 py-2 text-left ${open === r.id ? 'bg-hover' : ''}`}
                >
                  <span className="num text-[22px]">{r.count ?? '–'}</span>
                  <span className="truncate text-[16px] text-muted">{r.label}</span>
                  <span
                    className="block h-3.5 rounded-[4px]"
                    style={{
                      width: `${r.count ? Math.max(2, (r.count / max) * 100) : 1}%`,
                      background: 'var(--bar)',
                      opacity: r.count ? 1 : 0.25,
                    }}
                  />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <FunnelShape counts={rungs.map((r) => r.count)} width={width} height={H} />
            <div className="relative grid" style={{ gridTemplateColumns: `repeat(${rungs.length}, minmax(0, 1fr))` }}>
              {rungs.map((r, i) => (
                <button
                  key={r.id}
                  type="button"
                  aria-expanded={open === r.id}
                  title={r.note}
                  onClick={() => setOpen(open === r.id ? null : r.id)}
                  className={`press flex flex-col items-start rounded-2xl pb-3 pl-3 pt-3 text-left first:pl-0 hover:bg-hover ${open === r.id ? 'bg-hover' : ''}`}
                >
                  <span className="flex items-center gap-2">
                    <span className="num text-[32px]">{r.count ?? '–'}</span>
                    {i > 0 && r.count !== null && rungs[i - 1]!.count !== null && r.count < rungs[i - 1]!.count! && (
                      <Sign
                        now={r.count}
                        before={rungs[i - 1]!.count}
                        as={r.count - rungs[i - 1]!.count!}
                        than={`pages stop before this step`}
                      />
                    )}
                  </span>
                  <span className="mt-1 truncate text-[16px] text-muted">{r.label}</span>
                  <span aria-hidden className="block w-full" style={{ height: H + 16 }} />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {open && (
        <div className="fade-in mt-6">
          <PageRows
            key={open}
            v={v}
            rows={stopped}
            canEdit={canEdit}
            heading={
              <>
                <span className="num mr-2 text-[26px]">{stopped.length}</span>
                {STOP[open]}
              </>
            }
          />
        </div>
      )}
    </section>
  );
}

// what moved

/** Where a page stands: the left end is the top of Google. The dot moves toward it, or away. */
function Rail({ from, to, good }: { from: number; to: number; good: boolean }) {
  const W = 110;
  const at = (p: number) => 5 + (Math.sqrt(Math.max(0, Math.min(99, p - 1))) / Math.sqrt(99)) * (W - 10);
  const c = good ? 'var(--gained)' : 'var(--lost)';
  return (
    <svg width={W} height={14} aria-hidden className="shrink-0">
      <line x1={1} x2={W - 1} y1={7} y2={7} stroke="var(--axis)" strokeWidth={2} strokeLinecap="round" />
      <line x1={at(from)} x2={at(to)} y1={7} y2={7} stroke={c} strokeWidth={2} />
      <circle cx={at(from)} cy={7} r={2.5} fill="var(--surface)" stroke={c} strokeWidth={1.5} />
      <circle cx={at(to)} cy={7} r={4.5} fill={c} />
    </svg>
  );
}

function MoverRows({ title, rows, good }: { title: string; rows: Mover[]; good: boolean }) {
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 2 } as CSSProperties} aria-label={title}>
      <h2 className="card-h mb-1 flex h-9 items-center">{title}</h2>
      <Lines
        rows={rows.slice(0, 6)}
        id={(m) => m.page}
        name={(m) => pageName(m.page)}
        title={(m) => `${m.page}: from place ${Math.round(m.from)} to ${Math.round(m.to)}`}
        cols={[
          { key: 'rail', w: 110, phone: 0, get: (m) => <Rail from={m.from} to={m.to} good={good} /> },
          { key: 'place', w: 34, strong: true, get: (m) => Math.round(m.to) },
          {
            key: 'sign',
            w: 54,
            get: (m) => <Sign now={m.from} before={m.to} as={Math.round(m.from) - Math.round(m.to)} small />,
          },
        ]}
      />
    </section>
  );
}

function Moved({ v }: { v: TrafficView }) {
  const { up, down } = v.movers;
  if (!up.length && !down.length) return null;
  return (
    <div className={`grid grid-cols-1 gap-4 ${up.length && down.length ? 'lg:grid-cols-2' : ''}`}>
      {up.length > 0 && <MoverRows title="Climbing" rows={up} good />}
      {down.length > 0 && <MoverRows title="Falling" rows={down} good={false} />}
    </div>
  );
}

// what to do

/** A step's list holds page addresses and searches. An address is shown the way people read it. */
const said = (label: string) => (label.startsWith('/') ? pageName(label) : label);

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function Step({
  item,
  onDone,
  canEdit,
}: {
  item: TrafficView['plan'][number];
  onDone: (open: boolean) => void;
  canEdit: boolean;
}) {
  const done = item.state === 'done';
  const numbers = item.evidence.some((e) => e.shown !== undefined);
  return (
    <div className="fade-in px-2.5 pb-5 pt-2">
      <p className="max-w-[62ch] text-[16px] leading-relaxed text-ink-2">{item.why}</p>
      {item.evidence.length > 0 && (
        <ul className="mt-3 max-w-[760px]">
          {numbers && (
            <li className="grid grid-cols-[minmax(0,1fr)_64px_48px] gap-3 pb-1 text-right text-[15px] text-muted sm:grid-cols-[minmax(0,1fr)_84px_60px]">
              <span />
              <span>Shown</span>
              <span>Place</span>
            </li>
          )}
          {item.evidence.map((e) =>
            e.shown !== undefined ? (
              <li
                key={e.label}
                className="grid grid-cols-[minmax(0,1fr)_64px_48px] items-baseline gap-3 py-1.5 text-[16px] sm:grid-cols-[minmax(0,1fr)_84px_60px]"
              >
                <span className="truncate" title={e.label}>
                  {said(e.label)}
                </span>
                <span className="tnum text-right">{e.shown.toLocaleString('en-US')}</span>
                <span className="tnum text-right">{e.place === undefined ? '–' : Math.round(e.place)}</span>
              </li>
            ) : (
              <li key={`${e.label}${e.value}`} className="flex items-baseline justify-between gap-4 py-1.5 text-[16px]">
                {e.href ? (
                  <a
                    href={e.href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="min-w-0 truncate underline-offset-4 hover:underline"
                    title={e.label}
                  >
                    {e.label}
                  </a>
                ) : (
                  <span className="min-w-0 truncate" title={e.label}>
                    {said(e.label)}
                  </span>
                )}
                {e.value && (
                  <span className="hidden min-w-0 max-w-[50%] truncate text-[15px] text-muted sm:block" title={e.value}>
                    {e.value}
                  </span>
                )}
              </li>
            ),
          )}
        </ul>
      )}
      <p className="mt-3 flex items-center gap-2 text-[16px] font-medium">
        <Icon name="check" size={16} className="shrink-0" />
        {item.sign}
      </p>
      {canEdit && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!done && <CopyPrompt primary text={item.prompt} id={item.id} label="Give it to my AI" className={BTN} />}
          <button type="button" onClick={() => onDone(done)} className={BTN_QUIET}>
            {done ? 'Not done' : 'Done'}
          </button>
        </div>
      )}
    </div>
  );
}

function Plan({
  v,
  onItem,
  canEdit,
}: {
  v: TrafficView;
  onItem: (id: string, state: 'done' | 'open') => void;
  canEdit: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const items = v.plan.filter((p) => p.id !== 'connect');
  // Without Google's numbers, "nothing to do" would be a guess. The card above says what comes first.
  if (!items.length && !v.google) return null;
  const rows = [...items.filter((p) => p.state !== 'done'), ...items.filter((p) => p.state === 'done')];
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What to do">
      <h2 className="card-h mb-1 flex h-9 items-center">What to do</h2>
      <Lines
        rows={rows}
        id={(p) => p.id}
        first={8}
        name={(p) => <span className={p.state === 'done' ? 'text-muted line-through' : ''}>{capital(p.label)}</span>}
        icon={(p) => (
          <Icon
            name={p.state === 'done' ? 'check' : 'bolt'}
            size={18}
            className={p.state === 'done' ? 'text-up-good' : 'text-muted'}
          />
        )}
        cols={[
          { key: 'count', w: 52, strong: true, get: (p) => (p.state === 'done' ? '' : (p.count ?? '')) },
          {
            key: 'effort',
            w: 110,
            phone: 0,
            get: (p) => (
              <span className="inline-flex items-center gap-1.5 text-muted">
                <Icon name="history" size={14} />
                {p.effort}
              </span>
            ),
          },
        ]}
        onOpen={(p) => setOpen(open === p.id ? null : p.id)}
        isOpen={(p) => open === p.id}
        body={(p) => (
          <Step item={p} canEdit={canEdit} onDone={(wasDone) => onItem(`plan:${p.id}`, wasDone ? 'open' : 'done')} />
        )}
        empty="Nothing urgent."
      />
    </section>
  );
}

// where the numbers come from

function Sources({ v }: { v: TrafficView }) {
  return (
    <InfoTip side="right">
      <span className="block space-y-1.5">
        {v.google && (
          <span className="block">
            Google's numbers{v.google.lastDate ? ` up to ${dayLabel(v.google.lastDate)}` : ''}, sent{' '}
            {timeAgo(v.google.at)}.
          </span>
        )}
        {v.researchedAt && <span className="block">Pages read {timeAgo(v.researchedAt)}.</span>}
        <span className="block">Only what was really measured shows here.</span>
      </span>
    </InfoTip>
  );
}

// today, as it happens

interface Arrival {
  at: number;
  kind: string;
  source: string;
  channel?: string;
  path: string;
  label: string;
  country: string;
  visitor: string;
}

/** The AI product people know, for the company whose bot opened a page because someone asked it. */
const AI_PRODUCT: Record<string, string> = {
  OpenAI: 'ChatGPT',
  Anthropic: 'Claude',
  Google: 'Gemini',
  Meta: 'Meta AI',
  DuckDuckGo: 'Duck.ai',
};
const readerName = (r: TodayRead) => (r.purpose === 'user_fetch' ? (AI_PRODUCT[r.org] ?? r.org) : r.org) || r.bot;

/** `org`: the company whose reader opened the page; none for a person's visit. */
type Row = { key: string; at: number; source: string; page: string; org?: string };

/** The same visit can come from the live stream and from the saved numbers: show it once. */
function sameVisit(a: TodayVisit, b: TodayVisit): boolean {
  return a.visitor === b.visitor && a.channel === b.channel && Math.abs(a.at - b.at) < 60_000;
}
function sameRead(a: TodayRead, b: TodayRead): boolean {
  return a.bot === b.bot && a.path === b.path && Math.abs(a.at - b.at) < 15_000;
}

function TodayPart({ start, base }: { start: Today; base: string }) {
  const [saved, setSaved] = useState(start);
  // When the saved numbers were counted: anything after that isn't in them yet.
  const [savedAt, setSavedAt] = useState(() => Date.now());
  const [live, setLive] = useState<TodayVisit[]>([]);
  const [liveReads, setLiveReads] = useState<TodayRead[]>([]);
  const [, tick] = useState(0);
  const again = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setSaved(start);
    setSavedAt(Date.now());
  }, [start]);

  const refresh = useCallback(() => {
    const asked = Date.now();
    void getJSON<Today>(`${base}/grow/traffic/today`)
      .then((t) => {
        setSaved(t);
        setSavedAt(asked);
        setLive((l) => l.filter((v) => !t.visits.some((s) => sameVisit(s, v))));
        setLiveReads((l) => l.filter((r) => !(t.reads?.latest ?? []).some((s) => sameRead(s, r))));
      })
      .catch(() => {});
  }, [base]);
  const soon = useCallback(() => {
    if (again.current) clearTimeout(again.current);
    again.current = setTimeout(refresh, 5000);
  }, [refresh]);

  // Ask again now and then, so a new day starts at zero and "2 min ago" stays true.
  useEffect(() => {
    const t = setInterval(() => {
      tick((n) => n + 1);
      if (document.visibilityState === 'visible') refresh();
    }, 60_000);
    return () => {
      clearInterval(t);
      if (again.current) clearTimeout(again.current);
    };
  }, [refresh]);

  // The moment someone arrives from a search engine or an AI app, they're here. The saved numbers catch up a
  // few seconds later.
  useLiveEvent<Arrival[]>(base, 'feed', (items) => {
    const fresh = items.filter(
      (i) => i.kind === 'arrive' && (i.channel === 'organic_search' || i.channel === 'ai_search'),
    );
    if (!fresh.length) return;
    setLive((l) =>
      [
        ...fresh.map(
          (f): TodayVisit => ({
            at: f.at,
            channel: f.channel as TodayVisit['channel'],
            source: f.source || 'Search',
            page: f.label || f.path || '/',
            country: f.country,
            visitor: f.visitor,
          }),
        ),
        ...l,
      ].slice(0, 30),
    );
    soon();
  });
  // The same for a bot reading a page: Google rendering it, or an AI opening it for someone.
  useLiveEvent<TodayRead>(base, 'read', (r) => {
    setLiveReads((l) => [{ ...r, at: r.at || Date.now(), path: r.path || '/' }, ...l].slice(0, 20));
    soon();
  });

  const extra = live.filter((v) => !saved.visits.some((s) => sameVisit(s, v)));
  const savedReads = saved.reads?.latest ?? [];
  const extraReads = liveReads.filter((r) => !savedReads.some((s) => sameRead(s, r)));
  const search = saved.search + extra.filter((v) => v.channel === 'organic_search').length;
  const ai = saved.ai + extra.filter((v) => v.channel === 'ai_search').length;
  const rows: Row[] = [
    ...[...extra, ...saved.visits].map(
      (v): Row => ({ key: `v${v.visitor}${v.at}`, at: v.at, source: v.source, page: v.page }),
    ),
    ...[...extraReads, ...savedReads].map(
      (r): Row => ({
        key: `r${r.bot}${r.at}${r.path}`,
        at: r.at,
        source: readerName(r),
        page: r.path,
        org: r.org || r.bot,
      }),
    ),
  ].sort((a, b) => b.at - a.at);
  // Only what was really seen. Without the site's own server, AI apps that don't run scripts can't be seen,
  // so no "0".
  const newReads = extraReads.filter((r) => r.at > savedAt);
  const reads = saved.reads || newReads.length ? (saved.reads?.total ?? 0) + newReads.length : null;

  return (
    <section className="card rise p-4 sm:p-6" aria-live="polite" aria-label="Today">
      <header className="flex min-h-9 flex-wrap items-center gap-x-6 gap-y-2">
        <h2 className="card-h flex items-center gap-2.5">
          <LiveDot /> Today
        </h2>
        <span className="steps-fact" title="People from search">
          <Icon name="search" size={18} className="text-muted" />
          <b className="num">{search}</b>
        </span>
        <span className="steps-fact" title="People from AI">
          <Icon name="ai" size={18} className="text-muted" />
          <b className="num">{ai}</b>
        </span>
        {reads !== null && (
          <span
            className="steps-fact"
            title={`Pages read by bots${saved.reads?.by.length ? `: ${saved.reads.by.map((b) => `${b.org} ${b.hits}`).join(', ')}` : ''}`}
          >
            <Icon name="robot" size={19} className="text-muted" />
            <b className="num">{reads}</b>
          </span>
        )}
      </header>
      {rows.length > 0 && (
        <div className="mt-1.5">
          <Lines
            rows={rows}
            id={(r) => r.key}
            first={5}
            icon={(r) =>
              r.org ? (
                <AppLogo app={r.source} org={r.org} size={22} />
              ) : (
                <SourceLogo source={r.source} channel="organic_search" size={22} />
              )
            }
            name={(r) => (
              <>
                {r.source} <span className="ml-1.5 text-[15px] font-normal text-muted">{pageName(r.page)}</span>
              </>
            )}
            title={(r) => `${r.source} ${r.org ? 'read' : 'sent somebody to'} ${r.page}`}
            cols={[
              {
                key: 'who',
                w: 22,
                get: (r) => <Icon name={r.org ? 'robot' : 'user'} size={17} className="text-muted" />,
                title: (r) => (r.org ? 'A bot read it' : 'A person'),
              },
              { key: 'at', w: 82, phone: 70, get: (r) => <span className="text-muted">{timeAgo(r.at)}</span> },
            ]}
          />
        </div>
      )}
    </section>
  );
}

// the page

export function TrafficTab({ report, part }: { report: Report | null; part: Part }) {
  const { base, canEdit, isDemo } = useApp();
  const q = useData<TrafficView>(`${base}/grow/traffic`);
  const v = q.data;
  const [job, setJob] = useState<TrafficJob | null>(null);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  const edit = canEdit && !isDemo;
  const phone = usePhone();

  useEffect(() => {
    if (v) setJob(v.job);
  }, [v]);

  useLiveEvent<{ type: string; step?: string; done?: number; of?: number }>(base, 'grow', (m) => {
    if (m.type === 'traffic-progress')
      setJob((j) => ({ startedAt: j?.startedAt ?? Date.now(), step: m.step ?? '', done: m.done ?? 0, of: m.of ?? 0 }));
    else if (m.type === 'traffic') reload.current();
  });

  // Without the live stream (a proxy that buffers), still notice when it's done.
  useEffect(() => {
    if (!job) return;
    const t = setInterval(() => reload.current(), 5000);
    return () => clearInterval(t);
  }, [job]);

  const research = useCallback(
    async (quiet = false) => {
      try {
        setJob(await send<TrafficJob>('POST', `${base}/grow/traffic/research`));
      } catch (e) {
        if (!quiet && !(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
      }
    },
    [base],
  );

  // The first time an owner opens this, start reading the site. Nothing to press, and the page fills in by
  // itself.
  const started = useRef(false);
  useEffect(() => {
    if (!v || !edit || started.current || v.researchedAt || v.job) return;
    started.current = true;
    void research(true);
  }, [v, edit, research]);

  const setItem = useItems(q.reload);

  if (!v) {
    return (
      <div className="grid h-60 place-items-center text-muted">
        {q.error ? <span className="text-[17px]">{q.error}</span> : <Spinner />}
      </div>
    );
  }

  const tools = (
    <>
      <Sources v={v} />
      {edit &&
        !job &&
        (v.researchedAt ? (
          <button
            type="button"
            onClick={() => void research()}
            aria-label="Research again"
            title={`Research again. Last looked ${timeAgo(v.researchedAt)}.`}
            className={BTN_ICON}
          >
            <Icon name="refresh" size={19} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void research()}
            aria-label="Research my site"
            title="Reads every page, and who ranks. Takes a minute."
            className={`${BTN_SOFT} max-sm:!px-3.5`}
          >
            <Icon name="search" size={16} /> <span className="hidden sm:inline">Research my site</span>
          </button>
        ))}
    </>
  );
  // A phone has no room beside the names of the parts: there they stand in the first card.
  const inCard = phone && part === 'week' && Boolean(v.google);

  return (
    <div className="space-y-4">
      {!inCard && !(phone && v.researchedAt) && <PageTools>{tools}</PageTools>}

      {job && (
        <div className="fade-in px-1" aria-live="polite">
          <div className="flex items-center gap-2 text-[17px] font-medium">
            <LiveDot /> {job.step}
          </div>
          <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-s1-bar">
            <div
              className="h-full rounded-full bg-[var(--d1)] transition-[width] duration-500"
              style={{ width: job.of ? `${Math.round((job.done / job.of) * 100)}%` : '12%' }}
            />
          </div>
        </div>
      )}

      <div key={part} className="one-ask space-y-4">
        {part === 'week' && (
          <Panes
            id="traffic"
            panes={[
              {
                key: 'google',
                label: 'Google',
                icon: 'search',
                body: v.google ? <OnGoogle v={v} tools={inCard && tools} /> : <NoGoogle v={v} canEdit={edit} />,
              },
              v.today && base
                ? { key: 'today', label: 'Today', icon: 'bolt', body: <TodayPart start={v.today} base={base} /> }
                : null,
              {
                key: 'do',
                label: 'To do',
                icon: 'check',
                body: (
                  <>
                    <Plan v={v} onItem={(id, s) => void setItem(id, s)} canEdit={edit} />
                    <CitePart v={v} />
                  </>
                ),
              },
              {
                key: 'pages',
                label: 'Pages',
                icon: 'funnels',
                body: (
                  <>
                    <Funnel v={v} canEdit={edit} />
                    <Moved v={v} />
                  </>
                ),
              },
            ]}
          />
        )}
        {part === 'keywords' && <KeywordsPart v={v} report={report} canEdit={edit} onChange={() => reload.current()} />}
        {part === 'searches' && <SearchesPart v={v} canEdit={edit} onChange={() => reload.current()} />}
        {part === 'outside' && <OutsidePart v={v} canEdit={edit} onItem={setItem} />}
        {part === 'ai' && <AiPart v={v} canEdit={edit} />}
      </div>
    </div>
  );
}
