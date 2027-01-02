import { useId, useState, type CSSProperties, type PointerEvent } from 'react';
import { CONE_MIN_DAYS, type ConeDay, type ConeScore } from '@ranktape/shared';
import { useData } from '../api';
import { useApp } from '../context';
import { compact } from '../format';
import { useOnscreen } from '../onscreen';
import { TabCard } from './kit';
import { Spinner } from './ui';

interface Forecast {
  days: Array<ConeDay & { date: string }>;
  score: ConeScore | null;
  past: Array<{ date: string; visitors: number }>;
  needs: number;
}

const W = 600;
const H = 150;
const dayName = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
const n = (v: number) => compact(Math.round(v));

/**
 * The next two weeks of visitors: the last four weeks as they were, then a cone from today. The darker band
 * is where 8 days in 10 should land, the lighter one 19 in 20. The card never prints that promise, only how
 * often it held on this site's own past: "8 days in 10" above "held 60% of the time" was two answers to one
 * question.
 */
export function ForecastCard({ i = 6, waiting = false }: { i?: number; waiting?: boolean }) {
  const { base, qs } = useApp();
  const near = useOnscreen<HTMLElement>('next');
  const q = useData<Forecast>(`${base}/forecast?${qs}`, 10 * 60_000, near.where);
  return (
    <TabCard
      tabs={[['next', 'Next 2 weeks']]}
      tab="next"
      onTab={() => undefined}
      near={near}
      style={{ '--i': i } as CSSProperties}
    >
      <div
        className={`flex flex-1 flex-col ${waiting || (q.data && q.data.needs > 0) ? 'min-h-[112px]' : 'min-h-[272px]'}`}
      >
        {!q.data ? (
          <div className="grid flex-1 place-items-center py-10 text-muted">
            <Spinner />
          </div>
        ) : q.data.needs > 0 ? (
          <Weeks needs={q.data.needs} />
        ) : (
          <Cone f={q.data} />
        )}
      </div>
    </TabCard>
  );
}

/** Five weeks to learn a site's rhythm: a square a day, the ones it has filled in. */
function Weeks({ needs }: { needs: number }) {
  const seen = Math.max(0, CONE_MIN_DAYS - needs);
  return (
    <div className="flex flex-1 flex-col justify-center gap-3 px-1 py-4">
      <div className="flex gap-2 sm:gap-3" aria-hidden>
        {[0, 1, 2, 3, 4].map((w) => (
          <span key={w} className="grid flex-1 grid-cols-7 gap-[3px]">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <i key={d} className={`h-5 rounded-[4px] ${w * 7 + d < seen ? 'bg-bar' : 'bg-hover'}`} />
            ))}
          </span>
        ))}
      </div>
      <p className="text-[15px] text-muted">
        <b className="tnum font-semibold text-ink">
          {needs} more {needs === 1 ? 'day' : 'days'}
        </b>{' '}
        of visits, then your next 2 weeks are drawn here.
      </p>
    </div>
  );
}

function Cone({ f }: { f: Forecast }) {
  const [at, setAt] = useState<number | null>(null);
  const clip = `cone${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const all = f.past.length + f.days.length;
  // The height is set by the past and the likely band.
  const top = Math.max(1, ...f.past.map((p) => p.visitors), ...f.days.map((d) => d.hi80)) * 1.15;
  const x = (i: number) => (all > 1 ? (i / (all - 1)) * W : 0);
  const y = (v: number) => H - (v / top) * H;
  const start = f.past.length;
  const line = f.past.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.visitors).toFixed(1)}`).join('');
  // The cone starts from the last real day, so it grows out of the line.
  const last = f.past[f.past.length - 1];
  const from = last
    ? [
        {
          i: start - 1,
          lo80: last.visitors,
          hi80: last.visitors,
          lo95: last.visitors,
          hi95: last.visitors,
          mid: last.visitors,
        },
      ]
    : [];
  const pts = [...from, ...f.days.map((d, k) => ({ i: start + k, ...d }))];
  const band = (lo: 'lo80' | 'lo95', hi: 'hi80' | 'hi95') =>
    `M${pts.map((p) => `${x(p.i).toFixed(1)},${y(p[hi]).toFixed(1)}`).join('L')}L${[...pts]
      .reverse()
      .map((p) => `${x(p.i).toFixed(1)},${y(p[lo]).toFixed(1)}`)
      .join('L')}Z`;
  const mid = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.mid).toFixed(1)}`).join('');
  const today = f.days[0]!;
  const todayX = x(start);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(all - 1, Math.round(((e.clientX - r.left) / r.width) * (all - 1)))));
  };
  const tip =
    at === null
      ? null
      : at < start
        ? { date: f.past[at]!.date, words: `${n(f.past[at]!.visitors)} people` }
        : {
            date: f.days[at - start]!.date,
            words: `about ${n(f.days[at - start]!.mid)} · likely ${n(f.days[at - start]!.lo80)}–${n(f.days[at - start]!.hi80)}`,
          };
  const held = f.score ? Math.round(f.score.in80 * 100) : null;
  return (
    <div className="flex flex-1 flex-col gap-3 pb-1">
      <p className="text-[17px] leading-snug">
        <b className="font-semibold">Today: about {n(today.mid)} people</b>
        <span className="text-muted">
          {' '}
          · likely {n(today.lo80)}–{n(today.hi80)}
        </span>
      </p>
      <div
        className="relative min-h-[150px] flex-1"
        onPointerMove={move}
        onPointerLeave={() => setAt(null)}
        data-forecast
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
          role="img"
          aria-label={`Visitors for the last four weeks, and the next two: today about ${n(today.mid)}, likely ${n(today.lo80)} to ${n(today.hi80)}.`}
        >
          <line
            x1={todayX}
            x2={todayX}
            y1={0}
            y2={H}
            stroke="var(--q3)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={line}
            fill="none"
            stroke="var(--q6)"
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <clipPath id={clip}>
            <rect width={W} height={H} />
          </clipPath>
          <linearGradient id={`${clip}f`} gradientUnits="userSpaceOnUse" x1={0} y1={H} x2={0} y2={0}>
            <stop offset="0" stopColor="var(--d1)" stopOpacity={0.16} />
            <stop offset="1" stopColor="var(--d1)" stopOpacity={0.03} />
          </linearGradient>
          <g
            className="cone-open"
            clipPath={`url(#${clip})`}
            style={{ '--from': `${(todayX / W) * 100}%` } as CSSProperties}
          >
            <path d={band('lo95', 'hi95')} fill={`url(#${clip}f)`} />
            <path d={band('lo80', 'hi80')} fill="var(--d1)" fillOpacity={0.3} />
            <path
              d={mid}
              fill="none"
              stroke="var(--d1)"
              strokeWidth={2}
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          </g>
          {at !== null && (
            <line
              x1={x(at)}
              x2={x(at)}
              y1={0}
              y2={H}
              stroke="var(--ink)"
              strokeOpacity={0.35}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {tip && (
          <div
            className="pointer-events-none absolute -top-2 z-[2] -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg bg-ink px-2.5 py-1.5 text-[15px] text-surface shadow"
            style={{ left: `${Math.max(12, Math.min(88, ((at ?? 0) / Math.max(1, all - 1)) * 100))}%` }}
          >
            <b className="font-semibold">{dayName(tip.date)}</b> · {tip.words}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-3 w-3 rounded-sm bg-[var(--d1)] opacity-60" />
          {held === null ? (
            'Likely'
          ) : (
            <span title="Checked on your last 8 weeks">
              Likely, right <b className="font-semibold text-ink">{held}%</b> of the time
            </span>
          )}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-3 w-3 rounded-sm bg-[var(--d1)] opacity-25" />
          Possible
        </span>
      </div>
    </div>
  );
}
