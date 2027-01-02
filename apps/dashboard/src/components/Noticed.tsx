import type { CSSProperties } from 'react';
import type { Insight } from '../api';
import { Icon } from './icons';

/**
 * The brain's evidence, drawn (server: apps/server/src/notice/). Four weeks of the number as bars, and on the
 * last day the range that would have been normal for it: the day's bar lands outside that range, which is the
 * whole finding in one look. The past bars rise first, then the range, then the day.
 */
export function NormalBand({ band, kind }: { band: NonNullable<Insight['band']>; kind: Insight['kind'] }) {
  const W = 280;
  const H = 96;
  const n = band.recent.length;
  if (!n) return null;
  const top = Math.max(1, band.high, ...band.recent) * 1.08;
  const y = (v: number) => H - (Math.max(0, v) / top) * H;
  const step = W / n;
  const bw = Math.max(2, step - 3);
  const last = n - 1;
  const dayColor = kind === 'win' ? 'var(--up-good)' : 'var(--down-bad)';
  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-24 w-full overflow-visible"
        role="img"
        aria-label={`Normal for the day: ${band.low} to ${band.high}. It had ${band.value}.`}
      >
        {band.recent.map((v, i) =>
          i === last ? null : (
            <rect
              key={i}
              className="nb-bar"
              style={{ '--i': i } as CSSProperties}
              x={i * step + (step - bw) / 2}
              y={y(v)}
              width={bw}
              height={H - y(v)}
              rx={1.5}
              fill="var(--d1-soft)"
            />
          ),
        )}
        <rect
          className="nb-range"
          x={last * step - 1}
          y={y(band.high)}
          width={step + 2}
          height={Math.max(2, y(band.low) - y(band.high))}
          rx={3}
          fill="var(--d1-area)"
          stroke="var(--d1)"
          strokeWidth={1}
          strokeDasharray="3 2"
        />
        <rect
          className="nb-day"
          x={last * step + (step - bw) / 2}
          y={y(band.value)}
          width={bw}
          height={Math.max(1.5, H - y(band.value))}
          rx={1.5}
          fill={dayColor}
        />
      </svg>
      <figcaption className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[15px] text-muted">
        <span>
          Normal for the day{' '}
          <b className="tnum font-semibold text-ink">
            {band.low.toLocaleString('en-US')}–{band.high.toLocaleString('en-US')}
          </b>
        </span>
        <span>
          It had <b className="tnum font-semibold text-ink">{band.value.toLocaleString('en-US')}</b>
        </span>
      </figcaption>
    </figure>
  );
}

const MARK = {
  ok: { icon: 'check', className: 'text-d1-strong', word: 'Passed' },
  doubt: { icon: 'info', className: 'text-warning', word: 'Doubt' },
  unknown: { icon: 'minus', className: 'text-muted', word: 'Couldn’t check' },
} as const;

/** What the brain checked before saying anything: each test passed, raised a doubt, or couldn't run. */
export function Checked({ checks }: { checks: NonNullable<Insight['checks']> }) {
  return (
    <div>
      <div className="mb-2 text-[15px] font-medium text-muted">What I checked</div>
      <ul className="m-0 grid list-none grid-cols-1 gap-x-4 gap-y-1.5 p-0 sm:grid-cols-2">
        {checks.map((c) => {
          const m = MARK[c.state];
          return (
            <li key={c.label} className="flex min-w-0 items-start gap-2 text-[15px] leading-snug">
              <Icon name={m.icon} size={16} className={`mt-[3px] shrink-0 ${m.className}`} aria-label={m.word} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{c.label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
