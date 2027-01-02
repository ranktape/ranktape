import { useState, type CSSProperties, type PointerEvent } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { compact, money } from '../format';
import { Spinner } from './ui';

interface Spot {
  position: number;
  clicks: number | null;
  lo: number | null;
  hi: number | null;
  revenue: number | null;
  revenueLo: number | null;
  revenueHi: number | null;
}

type WhatIf =
  | { available: false; why: string }
  | {
      available: true;
      query: string;
      page: string;
      now: { position: number; clicks: number; impressions: number };
      spots: Spot[];
      score: { checked: number; in80: number } | null;
      moves: number;
      minMoves: number;
      currency: string;
    };

const SLOTS = 20;
const W = 600;
const H = 120;

/**
 * The what-if dial (gsc/whatif.ts): drag along Google's first two pages and read what this search would bring
 * at each spot, from the site's own click rate at that spot and how its own past moves really went.
 */
export function WhatIfDial({ query, page }: { query: string; page: string }) {
  const { base } = useApp();
  const q = useData<WhatIf>(`${base}/gsc/whatif?${new URLSearchParams({ query, page })}`, 10 * 60_000, null);
  if (!q.data)
    return (
      <div className="grid min-h-[236px] place-items-center text-muted">
        {q.error ? <p className="text-[15px]">The dial couldn't load just now.</p> : <Spinner />}
      </div>
    );
  if (!q.data.available) return <p className="py-6 text-center text-[15px] text-muted">{q.data.why}</p>;
  return <Dial d={q.data} />;
}

function Dial({ d }: { d: Extract<WhatIf, { available: true }> }) {
  const here = Math.min(SLOTS, Math.max(1, Math.round(d.now.position)));
  // Spots with a number: a move between pages this site has too few of has none.
  const offered = d.spots.filter((s) => s.clicks !== null).map((s) => s.position);
  const start =
    offered.includes(3) && here > 3
      ? 3
      : (offered.find((p) => p < here) ?? (offered.includes(here) ? here : (offered[0] ?? here)));
  const [at, setAt] = useState(start);
  const spot = d.spots.find((s) => s.position === at);
  const top = Math.max(1, ...d.spots.map((s) => s.hi ?? s.clicks ?? 0)) * 1.1;
  const slot = W / SLOTS;
  const y = (v: number) => H - (v / top) * H;
  const m = (n: number) => money(n, d.currency, { compact: true });
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = Math.max(1, Math.min(SLOTS, Math.floor(((e.clientX - r.left) / r.width) * SLOTS) + 1));
    if (offered.includes(p)) setAt(p);
  };
  const held = d.score ? Math.round(d.score.in80 * 100) : null;
  return (
    <div className="flex flex-col gap-3 py-1" data-whatif>
      <p className="text-[17px] leading-snug" aria-live="polite">
        {spot?.clicks == null ? (
          <>
            <b className="font-semibold">At #{at}: </b>
            <span className="text-muted">not enough of your own moves between page one and two to say yet.</span>
          </>
        ) : (
          <>
            <b className="font-semibold">
              At #{at}: about {compact(spot.clicks)} clicks
            </b>
            {spot.lo !== null && spot.hi !== null && (
              <span className="text-muted">
                {' '}
                · likely {compact(spot.lo)}–{compact(spot.hi)}
              </span>
            )}
            {spot.revenue !== null && spot.revenue >= 1 && (
              <span className="text-muted"> · about {m(Math.round(spot.revenue))}</span>
            )}
            <span className="text-muted"> in 28 days</span>
          </>
        )}
      </p>
      {offered.length > 1 && (
        // For keys and screen readers; the picture below is the dial for a pointer or a finger.
        <input
          type="range"
          min={offered[0]}
          max={offered[offered.length - 1]}
          step={1}
          value={at}
          onChange={(e) => {
            const p = Number(e.target.value);
            if (offered.includes(p)) setAt(p);
          }}
          aria-label="Position on Google"
          className="peer sr-only"
        />
      )}
      <div
        className="relative cursor-pointer touch-none select-none rounded-lg peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-[var(--d1)]"
        onPointerDown={pick}
        onPointerMove={(e) => e.buttons && pick(e)}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="block h-[120px] w-full"
          role="img"
          aria-label={`Clicks in 28 days at each position on Google. Now at ${d.now.position}.`}
        >
          <line
            x1={10 * slot}
            x2={10 * slot}
            y1={0}
            y2={H}
            stroke="var(--q3)"
            strokeDasharray="3 4"
            vectorEffect="non-scaling-stroke"
          />
          {Array.from({ length: SLOTS }, (_, i) => {
            const p = i + 1;
            const s = d.spots.find((x) => x.position === p);
            const x = i * slot + slot * 0.2;
            const w = slot * 0.6;
            const mid = x + w / 2;
            const on = p === at;
            if (!s || s.clicks == null)
              return <rect key={p} x={x} y={H - 3} width={w} height={3} rx={1.5} fill="var(--q3)" />;
            return (
              <g key={p} className="whatif-bar" style={{ '--i': i } as CSSProperties}>
                <rect
                  x={x}
                  y={y(s.clicks)}
                  width={w}
                  height={Math.max(2, H - y(s.clicks))}
                  rx={3}
                  fill="var(--d1)"
                  fillOpacity={on ? 0.7 : 0.22}
                />
                {s.lo !== null && s.hi !== null && (
                  <>
                    <line
                      x1={mid}
                      x2={mid}
                      y1={y(s.hi)}
                      y2={y(s.lo)}
                      stroke={on ? 'var(--d1-strong)' : 'var(--q5)'}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                    <line
                      x1={mid - w * 0.25}
                      x2={mid + w * 0.25}
                      y1={y(s.hi)}
                      y2={y(s.hi)}
                      stroke={on ? 'var(--d1-strong)' : 'var(--q5)'}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                    <line
                      x1={mid - w * 0.25}
                      x2={mid + w * 0.25}
                      y1={y(s.lo)}
                      y2={y(s.lo)}
                      stroke={on ? 'var(--d1-strong)' : 'var(--q5)'}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}
              </g>
            );
          })}
        </svg>
        <div
          className="mt-1 grid text-center text-[15px] text-muted"
          style={{ gridTemplateColumns: `repeat(${SLOTS}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: SLOTS }, (_, i) => {
            const p = i + 1;
            const label = p === here ? 'now' : p === at || p === 1 || p === 10 || p === 20 ? `#${p}` : '';
            return (
              <span
                key={p}
                className={`whitespace-nowrap ${p === 1 ? 'text-left' : p === SLOTS ? 'text-right' : ''} ${p === here ? 'font-semibold text-ink' : p === at ? 'font-semibold text-[var(--d1-strong)]' : ''}`}
              >
                {label}
              </span>
            );
          })}
        </div>
      </div>
      {d.spots.some((x) => x.clicks === null) && (
        <p className="text-[15px] text-muted">Grey: too few of your own moves between page one and two to say.</p>
      )}
      <p className="text-[15px] text-muted">
        {held !== null ? (
          <>
            Checked on {compact(d.score!.checked)} past moves of your searches: the likely range held{' '}
            <b className="font-semibold text-ink">{held}%</b> of the time.
          </>
        ) : d.moves < d.minMoves ? (
          <>
            No likely range yet: your searches have moved {d.moves} of the {d.minMoves} times it needs to learn from.
          </>
        ) : (
          <>Not checked yet: the older moves are still too few to check the newer ones on.</>
        )}
      </p>
    </div>
  );
}
