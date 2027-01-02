import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ENOUGH_TO_COMPARE,
  moodOf,
  periodWords,
  reportStory,
  type ClientReport,
  type ReportClimb,
  type ReportDay,
  type ReportPart,
  type ReportStep,
  type ReportWork,
} from '@ranktape/shared/src/clientReport';
import { compact, money } from '../format';
import { Share } from '../pages/grow/Race';
import { spot } from '../pages/grow/raceTrack';
import { useWidth } from '../pages/grow/trafficKit';
import { CountUp } from './kit';
import { Icon } from './icons';
import { BrandIcon, SiteIcon } from './logos';
import { Delta } from './ui';

/**
 * The report a client opens. It answers in the order they ask: did it go well, what does it look like, where
 * do we stand, what did you do, what is next. Everything can be played with, and nothing has to be: read top
 * to bottom it makes sense on its own, on a phone, on paper. The maker sees the same page, and writes on it
 * in place.
 */

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWords = (d: string, week = false) => {
  const [y, m, n] = d.split('-').map(Number) as [number, number, number];
  return `${week ? `${DAY_NAMES[new Date(Date.UTC(y, m - 1, n)).getUTCDay()]} ` : ''}${n} ${MON[m - 1]}`;
};
const full = (n: number) => Math.round(n).toLocaleString('en-US');

/** What the maker can change, right on the page. Without it, this is what the client sees. */
interface ReportEdit {
  onNote: (note: string) => void;
  onNext: (next: ReportStep[]) => void;
  hide: ReportPart[];
  onHide: (part: ReportPart, off: boolean) => void;
}

function Part({
  title,
  side,
  children,
  part,
  edit,
  off,
}: {
  title: string;
  side?: ReactNode;
  children: ReactNode;
  part?: ReportPart;
  edit?: ReportEdit;
  off?: boolean;
}) {
  return (
    <section className={`rep-part ${off ? 'is-off' : ''}`}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <h2 className="text-[22px] font-semibold tracking-tight sm:text-[26px]">{title}</h2>
        <div className="flex items-center gap-3">
          {!off && side}
          {edit && part && (
            <button
              type="button"
              onClick={() => edit.onHide(part, !off)}
              aria-label={off ? 'Show to the client' : 'Leave out'}
              title={off ? 'Show to the client' : 'Leave out'}
              className={`press rep-tool inline-flex h-10 items-center justify-center gap-1.5 rounded-xl text-[15px] text-muted hover:bg-hover hover:text-ink ${off ? 'px-3' : 'w-10'}`}
            >
              <Icon name={off ? 'eye' : 'eyeOff'} size={17} /> {off && 'Show'}
            </button>
          )}
        </div>
      </div>
      {!off && <div className="mt-5 sm:mt-6">{children}</div>}
    </section>
  );
}

/** The period day by day, the one before as a dashed line, and a flag on each day something went live. */
function MonthLine({
  days,
  unit,
  work,
  lit,
  onLit,
}: {
  days: ReportDay[];
  unit: string;
  work: ReportWork[];
  lit: string | null;
  onLit: (id: string | null) => void;
}) {
  const [ref, w] = useWidth<HTMLDivElement>(900);
  const [at, setAt] = useState<number | null>(null);
  const H = w < 560 ? 200 : 260;
  const top = 34;
  const max = Math.max(...days.map((d) => Math.max(d.n, d.was)), 4);
  const x = (i: number) => (days.length < 2 ? w / 2 : 6 + (i / (days.length - 1)) * (w - 12));
  const y = (n: number) => top + (1 - n / max) * (H - top - 26);
  const path = (pick: (d: ReportDay) => number) =>
    days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(pick(d)).toFixed(1)}`).join('');
  const now = path((d) => d.n);
  const flags = useMemo(
    () => work.map((k, n) => ({ k, n: n + 1, i: days.findIndex((d) => d.day === k.day) })).filter((f) => f.i >= 0),
    [work, days],
  );
  const d = at === null ? null : days[at];
  const move = (clientX: number, box: DOMRect) =>
    setAt(
      Math.max(
        0,
        Math.min(days.length - 1, Math.round(((clientX - box.left - 6) / Math.max(1, w - 12)) * (days.length - 1))),
      ),
    );
  const step = (by: number) => setAt((v) => Math.max(0, Math.min(days.length - 1, (v ?? days.length - 1) + by)));
  return (
    <div ref={ref} className="relative select-none">
      <div className="mb-1 min-h-[26px] text-[16px]" aria-live="polite">
        {d ? (
          <span>
            <span className="text-muted">{dayWords(d.day, true)}</span>{' '}
            <b className="tnum font-semibold">{full(d.n)}</b> {unit}{' '}
            <span className="tnum text-muted">· {full(d.was)} the time before</span>
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-x-5 text-[15px] text-muted">
            <span className="inline-flex items-center gap-2">
              <i className="block h-[3px] w-5 rounded-full bg-[var(--d1)]" /> This time
            </span>
            <span className="inline-flex items-center gap-2">
              <i className="block w-5 border-t-2 border-dashed border-[var(--prev)]" /> The time before
            </span>
            {flags.length > 0 && (
              <span className="inline-flex items-center gap-2">
                <i className="rep-flag is-key">1</i> What we did
              </span>
            )}
          </span>
        )}
      </div>
      <svg
        width={w}
        height={H}
        viewBox={`0 0 ${w} ${H}`}
        role="img"
        aria-label={`${unit}, day by day`}
        tabIndex={0}
        className="block touch-pan-y outline-offset-4"
        onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            step(e.key === 'ArrowLeft' ? -1 : 1);
          }
        }}
      >
        <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="var(--border)" />
        <path
          d={`${now}L${x(days.length - 1).toFixed(1)} ${y(0)}L${x(0).toFixed(1)} ${y(0)}Z`}
          fill="var(--d1-area)"
          className="rep-area"
        />
        <path
          d={path((k) => k.was)}
          fill="none"
          stroke="var(--prev)"
          strokeWidth={2}
          strokeDasharray="2 5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={now}
          fill="none"
          stroke="var(--d1)"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          className="rep-draw"
        />
        {flags.map((f) => (
          <line
            key={f.k.id}
            x1={x(f.i)}
            x2={x(f.i)}
            y1={top - 8}
            y2={y(days[f.i]!.n)}
            stroke="var(--ink)"
            strokeWidth={lit === f.k.id ? 1.5 : 1}
            opacity={lit === f.k.id ? 0.7 : 0.18}
          />
        ))}
        {d && at !== null && (
          <>
            <line x1={x(at)} x2={x(at)} y1={top} y2={y(0)} stroke="var(--ink)" opacity={0.25} />
            <circle cx={x(at)} cy={y(d.n)} r={5} fill="var(--d1)" stroke="var(--surface)" strokeWidth={2.5} />
          </>
        )}
        {[0, Math.floor((days.length - 1) / 2), days.length - 1].map((i, k) => (
          <text
            key={k}
            x={x(i)}
            y={H - 4}
            fontSize={14}
            fill="var(--muted)"
            textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}
          >
            {days[i] ? dayWords(days[i]!.day) : ''}
          </text>
        ))}
      </svg>
      {flags.map((f) => (
        <button
          key={f.k.id}
          type="button"
          aria-label={f.k.what}
          title={f.k.what}
          onClick={() => onLit(lit === f.k.id ? null : f.k.id)}
          className={`rep-flag ${lit === f.k.id ? 'is-lit' : ''}`}
          style={{ left: `${(Math.max(11, Math.min(w - 11, x(f.i))) / w) * 100}%`, top: 34 }}
        >
          {f.n}
        </button>
      ))}
    </div>
  );
}

/** Drag from the time before to now, and every search walks to where it stands. It walks once by itself. */
function Climb({ rows, before, now }: { rows: ReportClimb[]; before: string; now: string }) {
  const [t, setT] = useState(1);
  const ref = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const seen = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting || touched.current) return;
        seen.disconnect();
        const start = performance.now() + 250;
        setT(0);
        const run = (time: number) => {
          if (touched.current) return;
          const p = Math.max(0, Math.min(1, (time - start) / 1500));
          setT(1 - (1 - p) ** 3);
          if (p < 1) frame = requestAnimationFrame(run);
        };
        frame = requestAnimationFrame(run);
      },
      { threshold: 0.35 },
    );
    seen.observe(el);
    // On paper it stands where it stands now.
    const paper = () => {
      touched.current = true;
      setT(1);
    };
    window.addEventListener('beforeprint', paper);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('beforeprint', paper);
    };
  }, []);
  const place = (r: ReportClimb) => {
    const from = r.from ?? 30;
    return from + (r.to - from) * t;
  };
  return (
    <div ref={ref}>
      <label className="rep-slide rep-tool">
        <span className={t < 0.5 ? 'text-ink' : ''}>{before}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(t * 100)}
          aria-label={`From ${before} to ${now}`}
          onChange={(e) => {
            touched.current = true;
            setT(Number(e.target.value) / 100);
          }}
          style={{ '--v': `${t * 100}%` } as CSSProperties}
        />
        <span className={t >= 0.5 ? 'text-ink' : ''}>{now}</span>
      </label>
      <ol className="mt-5">
        {rows.map((r) => {
          const p = place(r);
          const up = r.from === null || r.to < r.from;
          const shown = t > 0.98 ? r.to : t < 0.02 && r.from !== null ? r.from : p;
          return (
            <li
              key={r.q}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_64px]"
            >
              <span className="min-w-0 text-[17px] leading-snug [overflow-wrap:anywhere]">
                {r.q}
                {r.volume !== null && (
                  <span className="tnum ml-2 whitespace-nowrap text-[15px] text-muted">
                    {compact(r.volume)} a month
                  </span>
                )}
              </span>
              <span className="race-track order-last col-span-2 sm:order-none sm:col-span-1" aria-hidden>
                <i className="race-one" />
                {r.from !== null && <i className="rep-was" style={{ insetInlineStart: `${spot(r.from)}%` }} />}
                <span
                  className={`rep-dot ${up ? '' : 'is-down'}`}
                  style={{ insetInlineStart: `${spot(p)}%`, opacity: r.from === null ? 0.15 + t * 0.85 : 1 }}
                />
              </span>
              <span
                className="num text-right text-[24px]"
                aria-label={r.from === null ? `New, at place ${r.to}` : `From place ${r.from} to ${r.to}`}
              >
                {r.from === null && t < 0.1 ? '–' : Math.max(1, Math.round(shown))}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-[15px] text-muted">Pale: Google’s page one. Ring: where it stood before.</p>
    </div>
  );
}

const DID: Record<ReportWork['verdict'], { word: string; icon: string; tone: string }> = {
  helped: { word: 'It helped', icon: 'check', tone: 'text-[var(--up-good)]' },
  hurt: { word: 'Fewer came after', icon: '', tone: 'text-[var(--down-bad)]' },
  no_change: { word: 'No clear change', icon: '', tone: 'text-muted' },
  too_few: { word: 'Too few visits to tell', icon: '', tone: 'text-muted' },
  too_early: { word: 'Too early to tell', icon: '', tone: 'text-muted' },
};

/** Text that is written where it is read. It saves when you leave it. */
function Write({
  value,
  onSave,
  placeholder,
  className = '',
  most,
}: {
  value: string;
  onSave: (v: string) => void;
  placeholder: string;
  className?: string;
  most: number;
}) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={text}
      maxLength={most}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
      className={`rep-write ${className}`}
    />
  );
}

export function ReportView({
  report,
  edit,
  onYes,
  onSays,
}: {
  report: ClientReport;
  edit?: ReportEdit;
  onYes?: (step: string) => Promise<void>;
  onSays?: (text: string) => Promise<void>;
}) {
  const { facts: f, words, replies } = report;
  const story = reportStory(f);
  const g = f.google;
  const [chart, setChart] = useState<'google' | 'visits'>(g ? 'google' : 'visits');
  const [lit, setLit] = useState<string | null>(null);
  const [says, setSays] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const off = new Set(edit?.hide ?? []);
  const month = f.period === '28d' ? 'Now' : periodWords(f).split(' ')[0]!;
  const before = f.period === '28d' ? 'Before' : `${f.days} days before`;
  const days = chart === 'google' && g ? g.daily : f.visits.daily;
  const hasVisits = f.visits.daily.length > 0;
  const press = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
    } finally {
      setBusy(null);
    }
  };
  const numbers: Array<{
    key: string;
    label: string;
    value: ReactNode;
    delta?: ReactNode;
    chart?: 'google' | 'visits';
    part?: ReportPart;
  }> = [
    ...(g
      ? [
          {
            key: 'google',
            label: 'Visits from Google',
            value: <CountUp value={g.clicks} format={full} />,
            delta: moodOf(g.clicks, g.before) !== 'start' && <Delta cur={g.clicks} prev={g.before} />,
            chart: 'google' as const,
          },
        ]
      : []),
    ...(g
      ? [
          {
            key: 'one',
            label: 'Page one searches',
            value: <CountUp value={g.pageOne} format={full} />,
            delta: g.pageOne !== g.pageOneBefore && (
              <span className="tnum text-[15px] text-muted">{g.pageOneBefore} before</span>
            ),
          },
        ]
      : []),
    ...(hasVisits
      ? [
          {
            key: 'visits',
            label: 'People in all',
            value: <CountUp value={f.visits.people} format={full} />,
            delta: f.visits.before >= ENOUGH_TO_COMPARE && <Delta cur={f.visits.people} prev={f.visits.before} />,
            chart: 'visits' as const,
            part: 'visits' as const,
          },
        ]
      : []),
    ...(f.money
      ? [
          {
            key: 'money',
            label: 'Sales',
            value: money(f.money.made, f.currency, { compact: true }),
            delta: f.money.before > 0 && <Delta cur={f.money.made} prev={f.money.before} />,
            part: 'money' as const,
          },
        ]
      : []),
  ];
  // One button asks to be pressed; the others wait their turn.
  const first = words.next.find((s) => !replies.yes[s.id])?.id;
  const aiMax = Math.max(...f.ai.from.map((a) => a.people), 1);
  return (
    <article className="rep">
      <header className="rep-hero">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[17px]">
          <span className="inline-flex min-w-0 items-center gap-3 font-semibold">
            <SiteIcon domain={f.domain} size={26} /> <span className="truncate">{f.name}</span>
          </span>
          <span className="text-muted">{periodWords(f)}</span>
        </div>
        <h1 className="mt-6 max-w-[18ch] text-balance text-[38px] font-semibold leading-[1.04] tracking-[-0.035em] sm:text-[60px]">
          {story.title}
        </h1>
        <p className="mt-4 max-w-[46ch] text-[19px] leading-relaxed text-ink-2 sm:text-[21px]">{story.line}</p>
      </header>

      {(edit || words.note) && (
        <section className="rep-note">
          {words.by.site && <SiteIcon domain={words.by.site} size={24} />}
          <div className="min-w-0 flex-1">
            {edit ? (
              <Write
                value={words.note}
                onSave={edit.onNote}
                placeholder="Say it in your own words: what happened, and why"
                most={1200}
                className="text-[18px] leading-relaxed"
              />
            ) : (
              <p className="max-w-[68ch] whitespace-pre-line text-[18px] leading-relaxed">{words.note}</p>
            )}
            {words.by.name && <div className="mt-2 text-[16px] text-muted">{words.by.name}</div>}
          </div>
        </section>
      )}

      <section className="rep-part">
        <div className="rep-numbers">
          {numbers.map((n) => {
            const can = Boolean(n.chart && days.length && numbers.filter((x) => x.chart).length > 1);
            const Tag = can ? 'button' : 'div';
            const gone = Boolean(n.part && off.has(n.part));
            return (
              <div key={n.key} className={`relative ${gone ? 'opacity-40' : ''}`}>
                <Tag
                  {...(can
                    ? { type: 'button' as const, onClick: () => setChart(n.chart!), 'aria-pressed': chart === n.chart }
                    : {})}
                  className={`rep-number ${can ? 'press' : ''} ${can && chart === n.chart ? 'is-on' : ''}`}
                >
                  <span className="block text-[15px] text-ink-2">{n.label}</span>
                  <span className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5">
                    <span className="num text-[32px] sm:text-[40px]">{n.value}</span>
                    {n.delta}
                  </span>
                </Tag>
                {edit && n.part && (
                  <button
                    type="button"
                    onClick={() => edit.onHide(n.part!, !gone)}
                    aria-label={gone ? `Show ${n.label} to the client` : `Leave ${n.label} out`}
                    title={gone ? 'Left out. Press to show it.' : 'Leave it out'}
                    className="press rep-tool absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink"
                  >
                    <Icon name={gone ? 'eye' : 'eyeOff'} size={15} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {days.length > 1 && (
          <div className="mt-7">
            <MonthLine
              key={chart}
              days={days}
              unit={chart === 'google' ? 'visits from Google' : 'people'}
              work={off.has('work') ? [] : f.work}
              lit={lit}
              onLit={setLit}
            />
          </div>
        )}
      </section>

      {f.climb.length > 0 && (
        <Part title="Your places on Google" part="climb" edit={edit} off={off.has('climb')}>
          <Climb rows={f.climb} before={before} now={month} />
        </Part>
      )}

      {f.rivals && f.rivals.length > 1 && (
        <Part
          title="You and the others"
          side={<span className="text-[15px] text-muted">People a month who can find them</span>}
          part="rivals"
          edit={edit}
          off={off.has('rivals')}
        >
          <Share racers={f.rivals} />
        </Part>
      )}

      {(f.ai.people > 0 || f.ai.named) && (
        <Part title="When people ask an AI" part="ai" edit={edit} off={off.has('ai')}>
          <div className="grid grid-cols-1 gap-x-14 gap-y-8 md:grid-cols-2">
            {f.ai.people > 0 && (
              <div>
                <div className="flex items-baseline gap-2.5">
                  <span className="num text-[34px]">{full(f.ai.people)}</span>
                  <span className="text-[16px] text-ink-2">came from an AI's answer</span>
                </div>
                <ul className="mt-4 space-y-3">
                  {f.ai.from.map((a, i) => (
                    <li
                      key={a.name}
                      className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-x-3 text-[16px]"
                    >
                      <BrandIcon name={a.name} size={20} />
                      <span className="min-w-0">
                        <span className="block truncate">{a.name}</span>
                        <span
                          className="rowbar rowbar-under"
                          style={
                            { '--w': `${(a.people / aiMax) * 100}%`, '--hue': 'var(--c-ai)', '--i': i } as CSSProperties
                          }
                          aria-hidden
                        >
                          <i />
                        </span>
                      </span>
                      <span className="tnum">{full(a.people)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {f.ai.named && (
              <div>
                <div className="flex items-baseline gap-2.5">
                  <span className="num text-[34px]">{f.ai.named.names.find((n) => n.you)?.times ?? 0}</span>
                  <span className="text-[16px] text-ink-2">of {f.ai.named.asked} answers named you</span>
                </div>
                <ul className="mt-4 space-y-3">
                  {f.ai.named.names.map((n, i) => (
                    <li key={n.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-[16px]">
                      <span className="min-w-0">
                        <span className={`block truncate ${n.you ? 'font-semibold' : ''}`}>
                          {n.you ? 'You' : n.name}
                        </span>
                        <span
                          className="rowbar rowbar-under"
                          style={
                            {
                              '--w': `${(n.times / f.ai.named!.asked) * 100}%`,
                              '--hue': n.you ? 'var(--c-ai)' : 'var(--c-direct)',
                              '--i': i,
                            } as CSSProperties
                          }
                          aria-hidden
                        >
                          <i />
                        </span>
                      </span>
                      <span className="tnum">{n.times}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Part>
      )}

      {f.work.length > 0 && (
        <Part title="What we did" part="work" edit={edit} off={off.has('work')}>
          <ol>
            {f.work.map((k, i) => {
              const did = DID[k.verdict];
              return (
                <li key={k.id}>
                  <button
                    type="button"
                    aria-expanded={lit === k.id}
                    onClick={() => setLit(lit === k.id ? null : k.id)}
                    className={`press -mx-3 grid w-[calc(100%+1.5rem)] grid-cols-[26px_minmax(0,1fr)] items-start gap-x-3.5 gap-y-1 rounded-2xl px-3 py-3 text-left hover:bg-hover sm:grid-cols-[26px_64px_minmax(0,1fr)_auto] ${lit === k.id ? 'bg-hover' : ''}`}
                  >
                    <i className="rep-flag is-key">{i + 1}</i>
                    <span className="hidden text-[16px] text-muted sm:block">{dayWords(k.day)}</span>
                    <span className="min-w-0 text-[17px] leading-snug">{k.what}</span>
                    <span
                      className={`col-start-2 inline-flex items-center gap-1.5 text-[16px] sm:col-start-auto ${did.tone}`}
                    >
                      <span className="text-muted sm:hidden">{dayWords(k.day)} ·</span>
                      {did.icon && <Icon name={did.icon} size={15} strokeWidth={2.4} />}
                      {did.word}
                    </span>
                  </button>
                  {lit === k.id && (
                    <p className="fade-in max-w-[64ch] px-3 pb-3 pl-[52px] text-[16px] text-ink-2">{k.said}</p>
                  )}
                </li>
              );
            })}
          </ol>
        </Part>
      )}

      {(words.next.length > 0 || edit) && (
        <Part title="What comes next">
          <ul className="space-y-3">
            {words.next.map((s, i) => {
              const yes = replies.yes[s.id];
              return (
                <li key={s.id} className="rep-step">
                  <div className="min-w-0 flex-1">
                    {edit ? (
                      <>
                        <Write
                          value={s.title}
                          onSave={(title) =>
                            edit.onNext(
                              title.trim()
                                ? words.next.map((x, k) => (k === i ? { ...x, title } : x))
                                : words.next.filter((_, k) => k !== i),
                            )
                          }
                          placeholder="What to do"
                          most={140}
                          className="text-[19px] font-semibold leading-snug"
                        />
                        <Write
                          value={s.why}
                          onSave={(why) => edit.onNext(words.next.map((x, k) => (k === i ? { ...x, why } : x)))}
                          placeholder="Why it is worth it"
                          most={260}
                          className="mt-1 text-[16px] text-ink-2"
                        />
                      </>
                    ) : (
                      <>
                        <div className="text-[19px] font-semibold leading-snug">{s.title}</div>
                        {s.why && <p className="mt-1 max-w-[60ch] text-[16px] text-ink-2">{s.why}</p>}
                      </>
                    )}
                  </div>
                  {yes ? (
                    <span className="inline-flex h-11 items-center gap-2 text-[16px] font-medium text-[var(--up-good)]">
                      <span className="mark-in inline-grid h-6 w-6 place-items-center rounded-full bg-[var(--up-good)] text-white">
                        <Icon name="check" size={14} strokeWidth={3} />
                      </span>
                      {edit ? 'They said go ahead' : 'Going ahead'}
                    </span>
                  ) : edit ? (
                    <button
                      type="button"
                      aria-label="Remove this step"
                      onClick={() => edit.onNext(words.next.filter((_, k) => k !== i))}
                      className="press rep-tool grid h-11 w-11 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
                    >
                      <Icon name="x" size={17} />
                    </button>
                  ) : (
                    onYes && (
                      <button
                        type="button"
                        disabled={busy === s.id}
                        onClick={() => void press(s.id, () => onYes(s.id))}
                        className={`press rep-tool h-11 rounded-xl px-5 text-[16px] font-medium disabled:opacity-50 ${s.id === first ? 'bg-s1 text-on-s1' : 'bg-hover hover:bg-[var(--s1-bar-hover)]'}`}
                      >
                        Go ahead
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {edit && words.next.length < 5 && (
            <button
              type="button"
              onClick={() => edit.onNext([...words.next, { id: '', title: 'A new step', why: '' }])}
              className="press rep-tool mt-3 inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[16px] text-muted hover:bg-hover hover:text-ink"
            >
              <Icon name="plus" size={16} /> Add a step
            </button>
          )}
          {onSays && (
            <form
              className="rep-tool mt-6 flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (says.trim())
                  void press('says', async () => {
                    await onSays(says.trim());
                    setSays('');
                  });
              }}
            >
              <input
                value={says}
                onChange={(e) => setSays(e.target.value)}
                maxLength={600}
                aria-label="Write back"
                placeholder={words.by.name ? `Ask ${words.by.name} anything` : 'Ask anything'}
                className="rt-field h-12 w-full min-w-0 shrink-0 bg-hover px-4 text-[17px] sm:w-auto sm:flex-1 sm:shrink"
              />
              <button
                type="submit"
                disabled={!says.trim() || busy === 'says'}
                className="press h-12 rounded-xl bg-hover px-5 text-[16px] font-medium disabled:opacity-40"
              >
                Send
              </button>
            </form>
          )}
          {replies.says.length > 0 && (
            <ul className="mt-4 space-y-2">
              {replies.says.map((m) => (
                <li
                  key={m.at}
                  className="fade-in w-fit max-w-full rounded-2xl bg-s1-bar px-4 py-2.5 text-[16px] [overflow-wrap:anywhere]"
                >
                  {m.text}
                </li>
              ))}
            </ul>
          )}
        </Part>
      )}

      <footer className="rep-foot">
        {[
          g ? `Google's numbers are from Search Console, to ${dayWords(g.to)}` : '',
          'visits are counted on the site itself',
          f.rivals ? 'other sites are where they were last seen on Google' : '',
        ]
          .filter(Boolean)
          .join('; ')}
        . Compared with the {f.days} days before. Made on{' '}
        {new Date(report.madeAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.
      </footer>
    </article>
  );
}
