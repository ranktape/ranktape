import type { CSSProperties } from 'react';
import { compact, duration, FEW_VISITORS } from '../format';
import { usePhone } from '../media';
import { Icon } from './icons';
import { Sideways } from './ui';

/**
 * A funnel you can see: how many people are left at every step, drawn as one shape that narrows where they
 * leave. The same green line and soft fill as the dashboard's chart, because it's the same thing: people.
 * Only the step that loses the most is red, so the eye goes to the one worth fixing.
 */
interface FlowStep {
  label: string;
  kind?: string;
  match: string;
  count: number;
  pct_of_start: number;
  pct_of_previous: number;
  dropped: number;
  median_seconds: number | null;
}

/** What is counted at a moment RankTape finds by itself (server: analytics/found.ts). */
const COUNTED: Record<string, string> = {
  came: 'Opened a page',
  signup: 'Sent a sign-up form that went through, or continued with Google and the like',
  checkout: 'Left for the checkout',
  paid: 'Paid. Renewals are left out',
};

const H = 200;
const COL = 100;
/** How much of a step is flat before the shape bends down to the next one. */
const FLAT = 0.52;

/**
 * The line along the top of the shape, from the first step to the last. Never thinner than a hair, so a step
 * still shows.
 */
export function flowLine(pcts: number[], height = H): string {
  const y = (pct: number) => Math.round((height - Math.max(1.5, Math.min(100, pct)) * (height / 100)) * 10) / 10;
  let d = `M0 ${y(pcts[0] ?? 0)}`;
  pcts.forEach((pct, i) => {
    const next = pcts[i + 1];
    const from = (i + FLAT) * COL;
    const to = (i + 1) * COL;
    if (next === undefined) d += ` H${to}`;
    else d += ` H${from} C${(from + to) / 2} ${y(pct)} ${(from + to) / 2} ${y(next)} ${to} ${y(next)}`;
  });
  return d;
}

/**
 * On a phone the steps stand under each other, each as wide as what is left of everybody, with what was lost
 * between them.
 */
function FunnelDown({ steps, onDrop, worst }: { steps: FlowStep[]; onDrop: (i: number) => void; worst: number }) {
  return (
    <ol>
      {steps.map((s, i) => {
        const next = steps[i + 1];
        return (
          <li key={i}>
            <div
              className="flex items-baseline justify-between gap-3 text-[16px]"
              title={(s.kind === 'moment' && COUNTED[s.match]) || s.match}
            >
              <span className="min-w-0 truncate font-medium">{s.label}</span>
              <span className="tnum flex shrink-0 items-baseline gap-2">
                <b className="text-[18px] font-semibold">{compact(s.count)}</b>
                {i > 0 && steps[0]!.count >= FEW_VISITORS && (
                  <span className="w-[46px] text-right text-[15px] text-muted">{s.pct_of_start}%</span>
                )}
              </span>
            </div>
            <div className="mt-1.5 h-3.5 overflow-hidden rounded-[5px] bg-[var(--s1-bar)]">
              <div
                className="t-grow h-full rounded-[5px] bg-[var(--d1)]"
                style={{ width: `${Math.max(1, s.pct_of_start)}%`, '--i': i } as CSSProperties}
              />
            </div>
            {next && (
              <button
                type="button"
                disabled={!next.dropped}
                onClick={() => onDrop(i)}
                className={`press tnum flex h-10 items-center gap-1.5 text-[16px] font-semibold ${i + 1 === worst ? 'text-down-bad' : 'text-muted'}`}
                aria-label={`${next.dropped} stopped here. See where they went`}
              >
                <Icon name="chevronDown" size={15} /> {next.dropped ? `−${compact(next.dropped)}` : '='}
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function FunnelFlow({ steps, onDrop }: { steps: FlowStep[]; onDrop: (i: number) => void }) {
  const phone = usePhone();
  const line = flowLine(steps.map((s) => s.pct_of_start));
  const width = steps.length * COL;
  const cols = { gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` };
  const worst = steps.reduce((w, s, i) => (s.dropped > (steps[w]?.dropped ?? 0) ? i : w), 0);
  if (phone) return <FunnelDown steps={steps} onDrop={onDrop} worst={worst} />;
  return (
    <Sideways>
      <div style={{ minWidth: steps.length * 150 }}>
        <div className="grid" style={cols}>
          {steps.map((s, i) => (
            <div key={i} className="min-w-0 pr-4">
              <div
                className="truncate text-[15px] text-muted"
                title={(s.kind === 'moment' && COUNTED[s.match]) || s.match}
              >
                {s.label}
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className={`num ${i === 0 || i === steps.length - 1 ? 'text-[34px]' : 'text-[26px]'}`}>
                  {compact(s.count)}
                </span>
                {i > 0 && steps[0]!.count >= FEW_VISITORS && (
                  <span className="tnum text-[16px] text-muted">{s.pct_of_start}%</span>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="relative mt-4">
          <svg
            viewBox={`0 0 ${width} ${H}`}
            preserveAspectRatio="none"
            className="rt-draw block h-[200px] w-full"
            role="img"
            aria-label={steps.map((s) => `${s.label}: ${s.count}`).join(', ')}
          >
            <defs>
              <linearGradient id="rt-flow" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--d1)" stopOpacity="0.26" />
                <stop offset="1" stopColor="var(--d1)" stopOpacity="0.06" />
              </linearGradient>
            </defs>
            <path d={`${line} V${H} H0 Z`} fill="url(#rt-flow)" />
            <path
              d={line}
              fill="none"
              stroke="var(--d1)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <div className="pointer-events-none absolute inset-0 grid" style={cols} aria-hidden>
            {steps.map((_, i) => (
              <span key={i} className={i ? 'border-l border-line' : ''} />
            ))}
          </div>
        </div>
        <div className="mt-3 grid" style={cols}>
          {steps.map((s, i) => {
            const next = steps[i + 1];
            return (
              <div key={i} className="min-w-0 pr-3">
                {next && next.dropped > 0 ? (
                  <button
                    type="button"
                    onClick={() => onDrop(i)}
                    className={`press group/lost tnum text-left text-[16px] font-semibold ${i + 1 === worst ? 'text-down-bad' : 'text-ink-2 hover:text-ink'}`}
                    title={`${100 - next.pct_of_previous}% stopped here${next.median_seconds !== null ? `. Those who went on took about ${duration(next.median_seconds)}` : ''}. Press to see where they went.`}
                  >
                    −{compact(next.dropped)}{' '}
                    <span className="inline-block text-muted transition-transform group-hover/lost:translate-x-0.5">
                      →
                    </span>
                  </button>
                ) : next ? (
                  <span className="text-[16px] text-muted">=</span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </Sideways>
  );
}
