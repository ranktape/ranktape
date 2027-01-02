import { useMemo, useState, type CSSProperties, type PointerEvent } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { compact, money } from '../format';
import { useOnscreen } from '../onscreen';
import { navigate } from '../router';
import { RING_OPTS, dayAngle, polar, ringAt, ringLayout, saleDot, type RingGeo } from '../rings';
import { ErrorNote, InfoTip, Spinner } from './ui';

/** What GET /:site/rings answers (apps/server/src/journey/rings.ts). */
type Group = 'search' | 'ai' | 'social' | 'direct' | 'other';
interface Ring {
  month: string;
  first: string;
  last: string;
  days: number;
  fromDay: number;
  toDay: number;
  people: number;
  visits: number;
  sales: number;
  revenue: number;
  sources: Record<Group, number>;
  releases: Array<{ day: number; what: string; said: string | null }>;
  saleDays: Array<{ day: number; n: number }>;
}
interface RingsData {
  currency: string;
  firstVisit: number | null;
  rings: Ring[];
}

const SIZE = 320;
const C = SIZE / 2;
const GROUPS: Array<{ id: Group; label: string; color: string }> = [
  { id: 'search', label: 'Search', color: 'var(--c-search)' },
  { id: 'ai', label: 'AI answers', color: 'var(--c-ai)' },
  { id: 'social', label: 'Social', color: 'var(--c-social)' },
  { id: 'direct', label: 'Direct', color: 'var(--c-direct)' },
  { id: 'other', label: 'Other', color: 'var(--s1-bar)' },
];

const monthName = (m: string, year = true) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    ...(year ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  });
const nth = (d: number) =>
  `${d}${d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'}`;

/**
 * Growth rings: the site's months as a tree's rings, the oldest in the middle. A thicker ring had more
 * people. Going clockwise from the top are the days of the month, so a release is a notch on its day and a
 * sale a dot on its day. This month's ring is still growing and stops at today. Pressing a ring (or the arrow
 * keys) shows that month beside it, and one press opens it on Home: the ring's numbers are Home's numbers for
 * that month.
 */
export function RingsCard({ i = 8 }: { i?: number }) {
  const { base, site } = useApp();
  const near = useOnscreen<HTMLElement>('rings');
  const q = useData<RingsData>(`${base}/rings`, undefined, near.where);
  const rings = q.data?.rings ?? [];
  return (
    <section
      ref={near.ref}
      className="card rise flex flex-col gap-4 p-5 lg:col-span-2"
      style={{ '--i': i } as CSSProperties}
      aria-label="Growth rings"
      data-rings
    >
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Growth rings</h2>
        {rings.length > 0 && q.data && (
          <span className="flex items-baseline gap-3">
            <span className="tnum text-[15px] text-muted">
              {rings.length === 1 ? 'Your first ring' : `${rings.length} months`}
            </span>
            <button
              type="button"
              onClick={() => savePicture(q.data!, site.domain)}
              className="press -my-1 rounded-[10px] px-2 py-1 text-[15px] font-semibold text-ink hover:bg-hover"
            >
              Save picture
            </button>
          </span>
        )}
      </header>
      {q.error && !q.data ? (
        <ErrorNote error={q.error} onRetry={q.reload} />
      ) : !q.data ? (
        <div className="grid min-h-[340px] place-items-center text-muted">
          <Spinner />
        </div>
      ) : rings.length === 0 ? (
        <p className="py-6 text-[16px] text-muted">The first ring starts with the first visit.</p>
      ) : (
        <Picture data={q.data} />
      )}
    </section>
  );
}

function Picture({ data }: { data: RingsData }) {
  const { rings, currency } = data;
  const geo = useMemo(() => ringLayout(rings), [rings]);
  const [at, setAt] = useState(rings.length - 1);
  const ring = rings[at]!;
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const scale = SIZE / box.width;
    const d = Math.hypot((e.clientX - box.left) * scale - C, (e.clientY - box.top) * scale - C);
    const k = ringAt(geo, d);
    if (k !== null) setAt(k);
  };
  const span =
    rings.length > 1
      ? `${monthName(rings[0]!.month)} to ${monthName(rings.at(-1)!.month)}`
      : monthName(rings[0]!.month);
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,340px)_1fr] md:items-center">
      <div>
        <input
          type="range"
          min={0}
          max={rings.length - 1}
          step={1}
          value={at}
          onChange={(e) => setAt(Number(e.target.value))}
          aria-label="Month"
          aria-valuetext={monthName(ring.month)}
          className="peer sr-only"
        />
        <div className="mx-auto w-full max-w-[340px] rounded-full peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-[var(--d1)]">
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="block h-auto w-full cursor-pointer touch-none select-none"
            style={{ '--n': rings.length } as CSSProperties}
            role="img"
            aria-label={`Growth rings, ${span}: one ring a month, thicker with more people.`}
            onPointerDown={pick}
            onPointerMove={(e) => (e.pointerType === 'mouse' || e.buttons) && pick(e)}
          >
            <line x1={C} x2={C} y1={C - 150 - 6} y2={C - 10} stroke="var(--axis)" strokeWidth={1} />
            <circle cx={C} cy={C} r={10} fill="var(--d1-soft)" />
            {geo.map((g, k) => (
              <Arc
                key={rings[k]!.month}
                g={g}
                k={k}
                dim={k !== at}
                now={k === rings.length - 1 && rings[k]!.toDay < rings[k]!.days}
              />
            ))}
            {rings.map((r, k) =>
              r.releases.map((rel) => {
                const t = dayAngle(rel.day, r.days);
                const [x1, y1] = polar(C, C, geo[k]!.inner - 1, t);
                const [x2, y2] = polar(C, C, geo[k]!.outer + 2.5, t);
                return (
                  <line
                    key={`${r.month}-r${rel.day}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="var(--ink)"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    opacity={k === at ? 1 : 0.35}
                    className="ring-mark"
                  />
                );
              }),
            )}
            {rings.map((r, k) =>
              r.saleDays.map((s) => {
                const [x, y] = polar(C, C, geo[k]!.mid, dayAngle(s.day, r.days));
                return (
                  <circle
                    key={`${r.month}-s${s.day}`}
                    cx={x}
                    cy={y}
                    r={saleDot(s.n, geo[k]!.width)}
                    fill="var(--money)"
                    stroke="var(--surface)"
                    strokeWidth={1.5}
                    opacity={k === at ? 1 : 0.35}
                    className="ring-mark"
                  />
                );
              }),
            )}
          </svg>
        </div>
        <div className="mt-3 flex items-center justify-center gap-4 text-[15px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <svg width="12" height="14" aria-hidden>
              <line x1="6" x2="6" y1="1" y2="13" stroke="var(--ink)" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            a release
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden>
              <circle cx="5" cy="5" r="3.5" fill="var(--money)" />
            </svg>
            a sale
          </span>
          <InfoTip side="right">
            One ring a month, the oldest in the middle. Thicker: more people. Clockwise from the top: its days.
          </InfoTip>
        </div>
      </div>
      <Month ring={ring} before={at > 0 ? rings[at - 1]! : null} isNow={at === rings.length - 1} currency={currency} />
    </div>
  );
}

/**
 * One month's ring: a circle drawn as a thick stroke, from its first day to its last (or today), clockwise
 * from the top.
 */
function Arc({ g, k, dim, now }: { g: RingGeo; k: number; dim: boolean; now: boolean }) {
  const circ = 2 * Math.PI * g.mid;
  const len = Math.max(0.0001, (g.a1 - g.a0) * circ);
  return (
    <circle
      cx={C}
      cy={C}
      r={g.mid}
      fill="none"
      stroke="var(--d1)"
      strokeWidth={g.width}
      strokeDasharray={`${len} ${circ}`}
      strokeDashoffset={-g.a0 * circ}
      transform={`rotate(-90 ${C} ${C})`}
      // Wood grain: every other month a little lighter, so neighbours read as two rings. This month is still
      // forming.
      opacity={(now ? 0.45 : k % 2 ? 0.78 : 1) * (dim ? 0.4 : 1)}
      className="ring-arc"
      style={{ '--i': k, '--len': len, '--circ': circ } as CSSProperties}
    />
  );
}

function Month({
  ring,
  before,
  isNow,
  currency,
}: {
  ring: Ring;
  before: Ring | null;
  isNow: boolean;
  currency: string;
}) {
  const whole = !isNow && ring.fromDay === 1 && before !== null && before.fromDay === 1;
  const change = whole && before.people > 0 ? ring.people / before.people - 1 : null;
  const visits = Math.max(1, ring.visits);
  const shown = ring.releases.slice(-3);
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-live="polite">
      <div>
        <h3 className="text-[17px] font-semibold tracking-[-0.01em]">
          {monthName(ring.month)}
          {isNow ? (
            <span className="font-normal text-muted"> · so far</span>
          ) : ring.fromDay > 1 ? (
            <span className="font-normal text-muted"> · from the {nth(ring.fromDay)}</span>
          ) : null}
        </h3>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
          <span className="tnum text-[34px] font-semibold leading-none tracking-[-0.03em]">{compact(ring.people)}</span>
          <span className="text-[16px] text-muted">{ring.people === 1 ? 'person' : 'people'}</span>
          {change !== null && Math.abs(change) >= 0.005 && (
            <span className={`tnum text-[15px] ${change > 0 ? 'text-[var(--up-good)]' : 'text-[var(--down-bad)]'}`}>
              {change > 0 ? '▲' : '▼'} {Math.abs(change * 100).toFixed(Math.abs(change) < 0.1 ? 1 : 0)}% on{' '}
              {monthName(before!.month, false)}
            </span>
          )}
          {isNow && (
            <span className="tnum text-[15px] text-muted">
              {ring.toDay} of {ring.days} days
            </span>
          )}
        </p>
      </div>

      {ring.visits > 0 && (
        <div>
          <p className="text-[15px] text-muted">
            Where {compact(ring.visits)} {ring.visits === 1 ? 'visit' : 'visits'} came from
          </p>
          <div className="mt-2 flex h-2 gap-[2px] overflow-hidden rounded-full" aria-hidden>
            {GROUPS.filter((g) => (ring.sources[g.id] ?? 0) > 0).map((g) => (
              <span key={g.id} style={{ width: `${(ring.sources[g.id] / visits) * 100}%`, background: g.color }} />
            ))}
          </div>
          <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[15px] sm:flex sm:flex-wrap sm:gap-x-5">
            {GROUPS.filter((g) => (ring.sources[g.id] ?? 0) > 0).map((g) => (
              <li key={g.id} className="flex items-center gap-1.5 whitespace-nowrap">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: g.color }} aria-hidden />
                <span className="text-ink-2">{g.label}</span>
                <span className="tnum text-muted">{Math.round((ring.sources[g.id] / visits) * 100)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1.5 text-[15px]">
        {ring.releases.length === 0 ? (
          <p className="text-muted">No release recorded this month.</p>
        ) : (
          <>
            <p className="text-ink-2">
              {ring.releases.length} {ring.releases.length === 1 ? 'release day' : 'release days'}
            </p>
            <ul className="space-y-1">
              {shown.map((r) => (
                <li key={r.day} className="min-w-0">
                  <span className="tnum text-muted">{nth(r.day)} · </span>
                  <span className="text-ink-2">{r.what}</span>
                  {r.said && <Said text={r.said} />}
                </li>
              ))}
            </ul>
            {ring.releases.length > shown.length && (
              <p className="text-muted">and {ring.releases.length - shown.length} more</p>
            )}
          </>
        )}
        <p className="text-ink-2">
          {ring.sales === 0 ? (
            <span className="text-muted">No sale this month.</span>
          ) : (
            <>
              {compact(ring.sales)} {ring.sales === 1 ? 'sale' : 'sales'}
              {ring.revenue !== 0 && (
                <span className="text-muted"> · {money(ring.revenue, currency, { compact: true })}</span>
              )}
            </>
          )}
        </p>
      </div>

      <button
        type="button"
        onClick={() => navigate({ view: 'overview', period: 'custom', from: ring.first, to: ring.last })}
        className="press -mx-2 self-start rounded-[10px] px-2 py-1.5 text-[15px] font-semibold text-ink hover:bg-hover"
      >
        Open {monthName(ring.month, false)} on Home →
      </button>
    </div>
  );
}

/**
 * The rings as a square picture to share (1080 × 1080, the size social sites show whole): the site, its
 * months, the same rings, releases and sales as the card, and the people they add up to. Drawn on a canvas in
 * the page's own colours, light or dark, and saved as a PNG. Nothing leaves the browser.
 */
function savePicture(data: RingsData, domain: string) {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
  const [bg, ink, muted, band, money] = [
    v('--surface', '#fff'),
    v('--ink', '#0b0d0c'),
    v('--muted', '#565b58'),
    v('--d1', '#1a1f1d'),
    v('--money', '#0b0d0c'),
  ];
  const font = getComputedStyle(document.body).fontFamily;
  const S = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.fillStyle = bg;
  g.fillRect(0, 0, S, S);
  const k = 390 / RING_OPTS.edge;
  const geo = ringLayout(data.rings, {
    core: RING_OPTS.core * k,
    edge: RING_OPTS.edge * k,
    gap: RING_OPTS.gap * k,
    floor: RING_OPTS.floor * k,
  });
  const cx = S / 2;
  const cy = 560;
  const last = data.rings.length - 1;
  geo.forEach((r, i) => {
    const ring = data.rings[i]!;
    g.globalAlpha = i === last && ring.toDay < ring.days ? 0.45 : i % 2 ? 0.78 : 1;
    g.strokeStyle = band;
    g.lineWidth = r.width;
    g.beginPath();
    g.arc(cx, cy, r.mid, -Math.PI / 2 + r.a0 * 2 * Math.PI, -Math.PI / 2 + r.a1 * 2 * Math.PI);
    g.stroke();
  });
  g.globalAlpha = 1;
  data.rings.forEach((ring, i) => {
    const r = geo[i]!;
    g.strokeStyle = ink;
    g.lineWidth = 1.5 * k;
    g.lineCap = 'round';
    for (const rel of ring.releases) {
      const t = dayAngle(rel.day, ring.days);
      const [x1, y1] = polar(cx, cy, r.inner - k, t);
      const [x2, y2] = polar(cx, cy, r.outer + 2.5 * k, t);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
    }
    for (const s of ring.saleDays) {
      const [x, y] = polar(cx, cy, r.mid, dayAngle(s.day, ring.days));
      g.beginPath();
      g.arc(x, y, saleDot(s.n, r.width / k) * k, 0, 2 * Math.PI);
      g.fillStyle = money;
      g.fill();
      g.lineWidth = 1.5 * k;
      g.strokeStyle = bg;
      g.stroke();
    }
  });
  const people = data.rings.reduce((a, r) => a + r.people, 0);
  const first = monthName(data.rings[0]!.month);
  const lastName = monthName(data.rings[last]!.month);
  g.textBaseline = 'alphabetic';
  g.fillStyle = ink;
  g.font = `600 44px ${font}`;
  g.fillText(domain, 64, 104);
  g.fillStyle = muted;
  g.font = `400 30px ${font}`;
  g.fillText(last ? `Growth rings · ${first} to ${lastName}` : `Growth rings · ${first}`, 64, 150);
  g.fillStyle = ink;
  g.font = `600 34px ${font}`;
  g.fillText(
    `${compact(people)} ${people === 1 ? 'person' : 'people'} in ${data.rings.length} ${data.rings.length === 1 ? 'month' : 'months'}`,
    64,
    S - 56,
  );
  g.fillStyle = muted;
  g.font = `400 26px ${font}`;
  g.textAlign = 'right';
  g.fillText('One ring a month · RankTape', S - 64, S - 58);
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${domain.replace(/[^a-z0-9.-]/gi, '_')}-growth-rings.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }, 'image/png');
}

/**
 * A release's verdict: its first sentence says what happened; the rest (the doubt, the updates rolling out,
 * what else went live) waits behind "Why", so the card reads at a glance and the reasons are one press away.
 */
function Said({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = text.split(/(?<=\.)\s+(?=[A-Z0-9])/);
  return (
    <span className="block text-muted">
      {first}
      {rest.length > 0 && (
        <>
          {open && <> {rest.join(' ')}</>}{' '}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="press rounded px-1 font-medium text-ink-2 hover:text-ink"
          >
            {open ? 'Less' : 'Why'}
          </button>
        </>
      )}
    </span>
  );
}
