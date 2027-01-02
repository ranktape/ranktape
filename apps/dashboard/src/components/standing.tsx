import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { countMove } from '../dayline';
import { compact, money, plural } from '../format';
import { usePhone } from '../media';
import { useOnscreen } from '../onscreen';
import { navigate, statsQuery } from '../router';
import { balls, names, nextWords, ROAD, stairs } from './climb';
import { GoogleMark } from './GoogleMark';
import { Icon } from './icons';
import { CountUp, HeaderButton, RingArc, RowBar, toneOf } from './kit';
import { DimIcon } from './logos';
import { Sign } from './Sign';
import { openGroup } from './open';
import { CardBody } from './ui';

/**
 * Where the site stands, as two pictures anyone can read:
 *
 *   the climb      Google. Four rings (how healthy the site is, how much of it Google and AI can use), then every search
 *                  as a ball on the stairs to first place, moving from where it stood before to where it stands now.
 *   the platforms  AI. One cell per app: people it sent, how that changed, and how many pages they came to.
 *
 * The numbers: apps/server/src/analytics/standing.ts. What we don't know is said, never drawn as a zero.
 */

export type StepId = 'back' | 'two' | 'one' | 'three' | 'first';
export interface Dot {
  q: string;
  place: number;
  was: number | null;
  shown: number;
  clicks: number;
  page: string;
}
export interface Climb {
  from: string;
  to: string;
  steps: Record<StepId, { now: number; before: number }>;
  total: number;
  totalBefore: number;
  dots: Dot[];
  next: (Dot & { into: StepId }) | null;
}
interface Rings {
  score: { value: number; before: number | null; fixes: number } | null;
  pages: { listed: number; of: number } | null;
  doors: { open: number; of: number } | null;
  /** the last test never got in */
  shut?: boolean;
}
interface Platform {
  name: string;
  people: number;
  before: number;
  pages: number;
  pagesBefore: number;
  revenue: number;
}
export interface Platforms {
  all: Omit<Platform, 'name'>;
  each: Platform[];
  google: { clicks: number; before: number | null; shown: number; pages: number; pagesBefore: number | null } | null;
}

// small pieces

/**
 * How many more or fewer than before, as a number: "+2" searches on page one, "+3" points of health. Nothing
 * when nothing moved.
 */
function Plus({ now, before }: { now: number; before: number | null }) {
  if (before === null || now === before) return null;
  return (
    <Sign
      now={now}
      before={before}
      as={now - before}
      sure={countMove(now, before) !== 'same'}
      than={`${compact(before)} in the days before`}
    />
  );
}

/**
 * One ring: a number out of a whole and what it counts. Its colour says how good that is. Press it for the
 * page behind it.
 */
function Gauge({
  value,
  text,
  label,
  note,
  badge,
  onOpen,
  empty,
}: {
  value: number | null;
  text: ReactNode;
  label: string;
  note?: string;
  badge?: ReactNode;
  onOpen?: () => void;
  empty?: string;
}) {
  const tone = value === null ? null : toneOf(value);
  const Tag = onOpen ? 'button' : 'div';
  return (
    <Tag
      type={onOpen ? 'button' : undefined}
      onClick={onOpen}
      className={`gauge ${onOpen ? 'press' : ''}`}
      title={[tone?.word ?? empty, note].filter(Boolean).join('. ')}
    >
      <span className="relative block h-[72px] w-[72px] shrink-0">
        <RingArc value={value} size={72} stroke={8} track="var(--s1-bar)" ink={tone?.ink ?? 'var(--s1-bar)'} />
        <span className="num absolute inset-0 grid place-items-center text-[22px]">
          {value === null ? <span className="text-faint">–</span> : text}
        </span>
      </span>
      <span className="gauge-name">
        {label}
        {badge}
      </span>
    </Tag>
  );
}

// the climb

const STEP_WORDS: Record<StepId, [string, string]> = {
  back: ['Page 3+', '3+'],
  two: ['Page two', 'Page 2'],
  one: ['Page one', 'Page 1'],
  three: ['Top three', 'Top 3'],
  first: ['First', '#1'],
};

/**
 * `part`: on a phone, and in Simple, its two halves stand apart: the rings are the website's own state, the
 * road is its searches.
 */
export function ClimbCard({ i = 2, part, bare = false }: { i?: number; part?: 'rings' | 'road'; bare?: boolean }) {
  const { base, qs, isShare, canEdit } = useApp();
  const near = useOnscreen<HTMLElement>(part ? `climb-${part}` : 'climb');
  const d = useData<{ climb: Climb | null; rings: Rings | null }>(`${base}/standing?${qs}`, undefined, near.where);
  const c = d.data?.climb ?? null;
  const r = d.data?.rings ?? null;
  const top = c ? c.steps.first.now + c.steps.three.now + c.steps.one.now : 0;
  const topBefore = c ? c.steps.first.before + c.steps.three.before + c.steps.one.before : 0;
  const go = (tab: string) => (isShare ? undefined : () => navigate({ view: 'grow', params: { tab } }));
  const rings = Boolean(r || c) && part !== 'road';
  // A share link has no way to connect anything, and an empty road says nothing to it.
  if (isShare && d.data && !c) return null;
  if (part === 'rings' && d.data && !rings) return null;
  const title = part === 'rings' ? 'Your website' : 'Your climb to #1';
  return (
    <section
      ref={near.ref}
      className="card rise p-4 sm:p-6"
      style={{ '--i': i } as CSSProperties}
      aria-busy={!d.data && !d.error}
      aria-label={title}
    >
      {!bare && part !== 'rings' && (
        <header className="flex items-center gap-2.5">
          <GoogleMark size={20} />
          <h2 className="min-w-0 flex-1 truncate text-[19px] font-semibold tracking-[-0.015em]">{title}</h2>
          {!isShare && (
            <HeaderButton icon="arrowRight" label="Every search" onClick={() => navigate({ view: 'seo' })} />
          )}
        </header>
      )}
      <CardBody failed={!d.data && d.error ? d.reload : null}>
        {!d.data ? (
          <div
            className={part === 'rings' ? 'h-[104px]' : part === 'road' ? 'h-[280px] sm:h-[316px]' : 'h-[440px]'}
            aria-hidden
          />
        ) : (
          <>
            {rings && (
              <div className={`gauges ${part ? '' : 'mt-4'}`}>
                {c && (
                  <Gauge
                    value={(top / c.total) * 100}
                    text={<Whole n={Math.round((top / c.total) * 100)} />}
                    label="On page one"
                    note={`${top} of ${plural(c.total, 'search', 'searches')}`}
                    badge={<Plus now={top} before={topBefore} />}
                    onOpen={isShare ? undefined : () => navigate({ view: 'seo' })}
                  />
                )}
                {r && (
                  <>
                    <Gauge
                      value={r.score?.value ?? null}
                      text={<CountUp value={r.score?.value ?? 0} format={(n) => String(Math.round(n))} />}
                      label="Health"
                      note={
                        r.score
                          ? r.score.fixes
                            ? `${plural(r.score.fixes, 'thing')} to fix`
                            : 'Nothing to fix'
                          : undefined
                      }
                      badge={r.score && <Plus now={r.score.value} before={r.score.before} />}
                      onOpen={go('fixes')}
                      empty={r.shut ? "Didn't open" : 'Not tested'}
                    />
                    <Gauge
                      value={r.pages ? (r.pages.listed / r.pages.of) * 100 : null}
                      text={<Whole n={r.pages ? Math.round((r.pages.listed / r.pages.of) * 100) : 0} />}
                      label="In Google"
                      note={r.pages ? `${r.pages.listed} of ${r.pages.of}` : undefined}
                      onOpen={go('google')}
                      empty="Not checked"
                    />
                    <Gauge
                      value={r.doors ? (r.doors.open / r.doors.of) * 100 : null}
                      text={<Whole n={r.doors ? Math.round((r.doors.open / r.doors.of) * 100) : 0} />}
                      label="AI can read"
                      note={r.doors ? `${r.doors.open} of ${r.doors.of} open` : undefined}
                      onOpen={go('ai')}
                      empty={r.shut ? "Didn't open" : 'Not checked'}
                    />
                  </>
                )}
              </div>
            )}
            {part !== 'rings' && (
              <Road c={c} flush={bare} onNext={isShare ? undefined : () => navigate({ view: 'seo' })} />
            )}
            {!c && canEdit && part !== 'rings' && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={go('connect')}
                  className="press inline-flex h-11 items-center gap-2 rounded-full bg-ink px-5 text-[16px] font-medium text-[var(--surface)]"
                >
                  Connect Google
                </button>
              </div>
            )}
          </>
        )}
      </CardBody>
    </section>
  );
}

const Whole = ({ n }: { n: number }) => (
  <>
    <CountUp value={n} format={(v) => String(Math.round(v))} />
    <span className="sr-only"> percent</span>
  </>
);

/** Quiet balls on the stairs before Google is connected: a picture of what will be here, never a number. */
const SOON: Dot[] = [
  [28, 5],
  [18, 9],
  [14.5, 14],
  [12, 6],
  [9, 16],
  [7.4, 8],
  [5, 11],
  [3, 7],
  [2, 12],
  [1, 9],
].map(([place, shown], i) => ({ q: String(i), place: place!, was: place!, shown: shown! ** 2, clicks: 0, page: '' }));

/** Room kept free over the two lowest steps for the search to work on next. */
const SKY = 92;

function Road({ c, onNext, flush = false }: { c: Climb | null; onNext?: () => void; flush?: boolean }) {
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const h = phone ? 236 : 316;
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => el.clientWidth && setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The balls start where each search stood before, and roll to where it stands now: the change is seen, not
  // read.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!w || arrived) return;
    const t = setTimeout(() => setArrived(true), 350);
    return () => clearTimeout(t);
  }, [w, arrived]);
  const [on, setOn] = useState<string | null>(null);
  const next = c ? nextWords(c) : null;
  // The words stand in the empty sky over the lowest steps; on a narrow screen there is no sky to spare, so
  // under it.
  const sky = Boolean(next) && w >= 760;
  const steps = stairs(w, h);
  const skyWide = (steps[2]?.x ?? 0) - 20;
  const all = useMemo(
    () => (w ? balls((c?.dots ?? SOON).slice(0, phone ? 26 : 60), w, h, phone ? 17 : 31, sky ? SKY : 0) : []),
    [c, w, h, phone, sky],
  );
  // On a phone the top step is narrow: a smaller flag at its far edge leaves the balls their room.
  const flag = { x: w - (phone ? 7 : 30), y: steps.at(-1)!.y, tall: phone ? 30 : 46, wide: phone ? 13 : 28 };
  const said = useMemo(
    () =>
      c && w
        ? names(all, w, 7.6, phone ? 2 : 6, [
            { l: flag.x - flag.wide - 2, r: flag.x + 4, t: flag.y - flag.tall - 4, b: flag.y },
            ...(sky ? [{ l: 0, r: skyWide, t: 0, b: SKY }] : []),
          ])
        : [],
    [all, c, w, phone, sky, skyWide, flag.x, flag.y, flag.tall, flag.wide],
  );
  const hot = all.find((b) => b.q === on);
  const words = next && c?.next && (
    <NextStep
      title={`${next.title}. ${next.line}. Shown ${compact(c.next.shown)} ${c.next.shown === 1 ? 'time' : 'times'}`}
      q={next.q}
      place={Math.round(c.next.place)}
      to={next.to}
      onOpen={onNext}
      onPoint={(v) => setOn(v ? next.q : null)}
    />
  );
  return (
    <>
      <div
        ref={box}
        className={`road relative ${flush ? '' : 'mt-5'} ${c ? '' : 'road-soon'}`}
        style={{ height: h }}
        onMouseLeave={() => setOn(null)}
      >
        {w > 0 && (
          <>
            <svg width={w} height={h} className="absolute inset-0" aria-hidden>
              {steps.map((s, i) => (
                <path key={s.id} className={`stair stair-${s.id}`} d={stairPath(s.x, s.y, s.w, h, i, steps.length)} />
              ))}
              <Flag {...flag} />
            </svg>
            {sky && (
              <div className="absolute left-0 top-0" style={{ width: skyWide }}>
                {words}
              </div>
            )}
            {steps.map((s) => {
              const n = c?.steps[s.id];
              return (
                <div
                  key={s.id}
                  className="absolute px-2.5 pb-2 sm:px-4 sm:pb-3"
                  style={{ left: s.x, width: s.w, bottom: 0 }}
                >
                  {n && (
                    <div className="num flex flex-wrap items-center gap-x-1.5 text-[22px] sm:text-[28px]">
                      {n.now}
                      {!phone && <Plus now={n.now} before={n.before} />}
                    </div>
                  )}
                  <div className="mt-0.5 truncate text-[15px] text-ink-2">{STEP_WORDS[s.id][phone ? 1 : 0]}</div>
                </div>
              );
            })}
            {all.map((b) => (
              <button
                key={b.q}
                type="button"
                tabIndex={c ? 0 : -1}
                aria-label={
                  c
                    ? `${b.q}: place ${b.place}${b.was !== null ? `, was ${b.was}` : ''}, shown ${b.shown} times`
                    : undefined
                }
                aria-hidden={c ? undefined : true}
                className={`ball move-${b.move} ${next?.q === b.q ? 'ball-next' : ''} ${on && on !== b.q ? 'ball-off' : ''}`}
                style={{
                  width: b.r * 2,
                  height: b.r * 2,
                  transform: `translate(${(arrived ? b.x : b.fromX) - b.r}px, ${(arrived ? b.y : b.fromY) - b.r}px)`,
                }}
                onMouseEnter={() => c && setOn(b.q)}
                onFocus={() => c && setOn(b.q)}
                onBlur={() => setOn(null)}
                onClick={() => c && setOn(b.q)}
              >
                {b.r >= 9 && (b.move === 'up' || b.move === 'down') && (
                  <svg
                    width={b.r * 0.8}
                    height={b.r * 0.8}
                    viewBox="0 0 10 10"
                    className={b.move === 'down' ? 'rotate-180' : ''}
                    aria-hidden
                  >
                    <path d="M5 1.6 9 8H1z" fill="currentColor" />
                  </svg>
                )}
              </button>
            ))}
            {said.map((n) => (
              <span
                key={n.q}
                className={`ball-name ${arrived ? 'opacity-100' : 'opacity-0'} ${on ? '!opacity-0' : ''}`}
                style={{ left: n.x, top: n.y }}
              >
                {n.q}
              </span>
            ))}
            {hot && c && (
              <div
                className="pop pointer-events-none absolute z-20 w-max max-w-[270px] px-3.5 py-3 text-[15px]"
                style={{
                  left: Math.min(w - 135, Math.max(135, hot.x)),
                  top: hot.y < 130 ? hot.y + hot.r + 10 : hot.y - hot.r - 10,
                  transform: `translate(-50%, ${hot.y < 130 ? '0' : '-100%'})`,
                }}
              >
                <div className="text-[16px] font-semibold tracking-[-0.01em]">{hot.q}</div>
                <div className="tnum mt-1 text-ink-2">
                  Place <b className="font-semibold text-ink">{hot.place}</b>
                  {hot.was !== null && hot.was !== hot.place && <span className="text-muted"> · was {hot.was}</span>}
                </div>
                <div className="tnum mt-0.5 text-muted">
                  Shown {compact(hot.shown)} · {plural(hot.clicks, 'click')}
                </div>
                {hot.page && <div className="mt-0.5 truncate font-mono text-[14px] text-muted">{hot.page}</div>}
              </div>
            )}
          </>
        )}
      </div>
      {!sky && words && <div className="mt-3">{words}</div>}
    </>
  );
}

/**
 * The one search to work on now, and how far it has to go. Its ball wears the same ring; pointing at the
 * words points at the ball.
 */
function NextStep({
  title,
  q,
  place,
  to,
  onOpen,
  onPoint,
}: {
  title: string;
  q: string;
  place: number;
  to: number;
  onOpen?: () => void;
  onPoint: (on: boolean) => void;
}) {
  const Tag = onOpen ? 'button' : 'div';
  return (
    <Tag
      type={onOpen ? 'button' : undefined}
      onClick={onOpen}
      onMouseEnter={() => onPoint(true)}
      onMouseLeave={() => onPoint(false)}
      title={title}
      className={`flex max-w-full items-center gap-2.5 text-left ${onOpen ? 'press' : ''}`}
    >
      <i className="next-ring shrink-0" />
      <span className="min-w-0 truncate text-[18px] font-semibold tracking-[-0.015em]">{q}</span>
      <span className="tnum flex shrink-0 items-center gap-1.5 text-[17px] text-muted">
        #{place}
        <Icon name="arrowRight" size={15} />
        <b className="font-semibold text-ink">#{to}</b>
      </span>
    </Tag>
  );
}

/** What the climb is for: a flag on the top step. */
function Flag({ x, y, tall, wide }: { x: number; y: number; tall: number; wide: number }) {
  const top = y - tall;
  return (
    <g>
      <path d={`M${x} ${y}V${top}`} stroke="var(--ink-2)" strokeWidth={2} strokeLinecap="round" />
      <path
        d={`M${x - 1} ${top}h-${wide}l${wide * 0.22} ${tall * 0.2}l-${wide * 0.22} ${tall * 0.2}h${wide}z`}
        fill="var(--bar-money)"
      />
    </g>
  );
}

/** One step: round where it stands free, square where the next one begins. */
function stairPath(x: number, y: number, w: number, h: number, i: number, n: number): string {
  const r = 10;
  const l = i === 0 ? r : 0;
  const right = i === n - 1 ? r : 0;
  // The top left corner is always free (the step before is lower); the top right only at the summit.
  return `M${x} ${y + r}a${r} ${r} 0 0 1 ${r} ${-r}H${x + w - right}${right ? `a${r} ${r} 0 0 1 ${r} ${r}` : ''}V${h - right}${right ? `a${r} ${r} 0 0 1 ${-r} ${r}` : ''}H${x + l}${l ? `a${r} ${r} 0 0 1 ${-r} ${-r}` : ''}Z`;
}

const RUNGS: StepId[] = ['back', 'two', 'one', 'three', 'first'];

/** A place on Google with the same five steps beside it, small: how far up the stairs this search stands. */
export function PlaceMark({ place }: { place: number }) {
  const at = ROAD.findIndex((s) => place >= s.to && (place < s.from || s.id === 'back'));
  const lit = at < 0 ? RUNGS.length - 1 : at;
  return (
    <span className="tnum inline-flex items-center justify-end gap-2" title={STEP_WORDS[RUNGS[lit]!][0]}>
      <span className="rungs" aria-hidden>
        {RUNGS.map((id, i) => (
          <i key={id} data-lit={i <= lit || undefined} />
        ))}
      </span>
      <span className="place-n text-right sm:min-w-[34px]">{place}</span>
    </span>
  );
}

// the platforms

const ALWAYS = ['ChatGPT', 'Gemini', 'Perplexity', 'Claude', 'Copilot', 'Grok'];
const GOOGLE_SAYS =
  "Clicks from Google's own AI answers, as Search Console counts them. Google shares them two days late.";

/** `earned`: a line of money under each app, for the AI page, once any of them has brought some. */
export function PlatformsCard({ i = 3, earned = false }: { i?: number; earned?: boolean }) {
  const { base, site, route, isShare, canEdit } = useApp();
  const near = useOnscreen<HTMLElement>(earned ? 'platforms-paid' : 'platforms');
  const d = useData<Platforms>(`${base}/platforms?${statsQuery(route, {})}`, undefined, near.where);
  const p = d.data;
  // Before the first visit from any AI there is nothing to compare with, and "+126" would only repeat the
  // number.
  const than = (n: number) => (p && p.all.before > 0 ? n : null);
  const see = (name: string) =>
    isShare ? navigate({ filters: { ...route.filters, ai_engine: name } }) : openGroup('ai_engine', name);
  const sent = new Map((p?.each ?? []).map((x) => [x.name, x]));
  // Google's AI answers are counted by Google itself, so the few of its visitors we can tell apart are not
  // shown twice.
  const own = sent.get('Google AI');
  const list = [
    ...(p?.each ?? []).filter((x) => x.name !== 'Google AI').map((x) => x.name),
    ...ALWAYS.filter((n) => !sent.has(n)),
  ].slice(0, 6);
  // One nobody has come from yet is a dash. Several are one place together, and each gets its own when
  // somebody does.
  const came = (name: string) => Boolean(sent.get(name)?.people || sent.get(name)?.before);
  const quiet = list.filter((n) => !came(n));
  const cells = quiet.length > 1 ? list.filter(came) : list;
  const most = Math.max(1, ...(p?.each ?? []).map((x) => x.people));
  const said = (x: Omit<Platform, 'name'>) => `${plural(x.people, 'person', 'people')}, on ${plural(x.pages, 'page')}`;
  const pays = (v: number) =>
    earned && (p?.all.revenue ?? 0) > 0 ? (v ? money(v, site.currency, { compact: true }) : '') : undefined;
  return (
    <section
      ref={near.ref}
      className="card rise overflow-hidden"
      style={{ '--i': i } as CSSProperties}
      aria-busy={!d.data && !d.error}
    >
      <header className="flex items-center gap-2.5 px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
        <span style={{ color: 'var(--c-ai)' }}>
          <Icon name="ai" size={20} />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-[19px] font-semibold tracking-[-0.015em]">AI platforms</h2>
        {!earned && !isShare && (
          <HeaderButton icon="arrowRight" label="Open AI" onClick={() => navigate({ view: 'ai' })} />
        )}
      </header>
      <CardBody failed={!p && d.error ? d.reload : null}>
        <div className="platforms platforms-three no-scrollbar">
          {!p ? (
            Array.from({ length: 8 }, (_, k) => <div key={k} className="platform" aria-hidden />)
          ) : (
            <>
              <Cell
                name="All"
                icon={<Icon name="grid" size={18} />}
                n={p.all.people}
                before={than(p.all.before)}
                title={said(p.all)}
                made={pays(p.all.revenue)}
              />
              {p.google ? (
                <Cell
                  name="Google AI"
                  icon={<GoogleMark size={18} />}
                  n={p.google.clicks}
                  before={p.google.before}
                  title={GOOGLE_SAYS}
                  onOpen={isShare ? undefined : () => navigate({ view: 'seo' })}
                />
              ) : own ? (
                <Cell
                  name="Google AI"
                  icon={<GoogleMark size={18} />}
                  n={own.people}
                  before={than(own.before)}
                  title={said(own)}
                  made={pays(own.revenue)}
                  w={(own.people / most) * 100}
                  onOpen={() => see('Google AI')}
                />
              ) : (
                <Cell
                  name="Google AI"
                  icon={<GoogleMark size={18} />}
                  off={canEdit ? 'Connect' : ''}
                  onOpen={canEdit ? () => navigate({ view: 'grow', params: { tab: 'connect' } }) : undefined}
                />
              )}
              {cells.map((name) => {
                const x = sent.get(name);
                return x && came(name) ? (
                  <Cell
                    key={name}
                    name={name}
                    icon={<DimIcon dim="ai_engine" value={name} size={18} />}
                    n={x.people}
                    before={than(x.before)}
                    title={said(x)}
                    made={pays(x.revenue)}
                    w={(x.people / most) * 100}
                    onOpen={() => see(name)}
                  />
                ) : (
                  <Cell
                    key={name}
                    name={name}
                    icon={<DimIcon dim="ai_engine" value={name} size={18} />}
                    off=""
                    title="Nobody yet"
                  />
                );
              })}
              {quiet.length > 1 && <Quiet names={quiet} beside={2 + cells.length} />}
            </>
          )}
        </div>
      </CardBody>
    </section>
  );
}

/** The apps nobody has come from yet, in the room that is left beside the others. */
function Quiet({ names: of, beside }: { names: string[]; beside: number }) {
  return (
    <div
      className="platform platform-quiet"
      style={{ '--wide': of.length, '--four': 4 - (beside % 4), '--three': 3 - (beside % 3) } as CSSProperties}
      title="Nobody yet"
    >
      <span className="flex flex-wrap gap-x-4 gap-y-2 text-[15px] font-medium text-ink-2">
        {of.map((name) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <DimIcon dim="ai_engine" value={name} size={17} />
            {name}
          </span>
        ))}
      </span>
      <span className="num mt-2.5 block text-[28px] text-faint">–</span>
    </div>
  );
}

/**
 * One app or platform: its mark, how many people, and how that moved. What else is known says itself to
 * whoever points at it.
 */
export function Cell({
  name,
  icon,
  n,
  before = null,
  value,
  sign,
  extra,
  made,
  w,
  hue = 'var(--d1)',
  off,
  title,
  pressed,
  onOpen,
}: {
  name: string;
  icon: ReactNode;
  n?: number;
  before?: number | null;
  value?: ReactNode;
  sign?: ReactNode;
  extra?: ReactNode;
  made?: string;
  w?: number;
  hue?: string;
  off?: string;
  title?: string;
  pressed?: boolean;
  onOpen?: () => void;
}) {
  const Tag = onOpen ? 'button' : 'div';
  return (
    <Tag
      type={onOpen ? 'button' : undefined}
      onClick={onOpen}
      title={title}
      aria-pressed={pressed}
      className={`platform group ${onOpen ? 'press hover:bg-hover' : ''} ${off !== undefined ? 'platform-off' : ''}`}
    >
      <span className="flex min-w-0 max-w-full items-center gap-2 text-[15px] font-medium text-ink-2">
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{name}</span>
      </span>
      {off !== undefined ? (
        <>
          <span className="num mt-2.5 block text-[28px] text-faint">–</span>
          {off && <span className="mt-1 block text-[15px] text-muted">{off}</span>}
        </>
      ) : (
        <>
          <span className="num mt-2.5 block text-[28px]">
            {value ?? <CountUp value={n ?? 0} format={(v) => compact(v)} />}
          </span>
          <span className="mt-1.5 flex h-[26px] max-w-full items-center gap-2 whitespace-nowrap" hidden={sign === null}>
            {sign ?? (
              <Sign
                now={n ?? 0}
                before={before}
                sure={countMove(n ?? 0, before ?? 0) !== 'same'}
                than="in the days before"
              />
            )}
            {made && <span className="platform-made tnum text-[15px] font-medium text-ink-2">{made}</span>}
            {extra}
          </span>
        </>
      )}
      {w !== undefined && <RowBar w={w} hue={hue} inset={16} className="!bottom-3" />}
    </Tag>
  );
}
