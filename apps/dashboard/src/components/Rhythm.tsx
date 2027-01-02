import { useMemo, useState } from 'react';
import { compact, money } from '../format';

/**
 * When people come: a week as 7 rows × 24 hours. Brighter = more visits (one hue, light → dark, so it reads
 * at a glance). Point at or tap a square for the number; the best hour carries a small lit LED.
 */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STEPS = ['var(--q1)', 'var(--q2)', 'var(--q3)', 'var(--q4)', 'var(--q5)', 'var(--q6)', 'var(--q7)'];

function hourLabel(h: number): string {
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

export function Rhythm({
  cells,
  currency,
}: {
  cells: Array<{ d: number; h: number; visits: number; revenue: number }>;
  currency: string;
}) {
  const [pick, setPick] = useState<{ d: number; h: number } | null>(null);
  const grid = useMemo(() => {
    const g = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ visits: 0, revenue: 0 })));
    for (const c of cells) if (c.d >= 1 && c.d <= 7) g[c.d - 1]![c.h] = { visits: c.visits, revenue: c.revenue };
    return g;
  }, [cells]);
  const max = Math.max(1, ...cells.map((c) => c.visits));
  const best = cells.reduce((a, c) => (c.visits > (a?.visits ?? -1) ? c : a), cells[0]);
  const byDay = grid.map((row) => row.reduce((s, c) => s + c.visits, 0));
  const topDay = byDay.indexOf(Math.max(...byDay));
  const shown = pick
    ? { ...grid[pick.d]![pick.h]!, d: pick.d, h: pick.h }
    : best
      ? { ...grid[best.d - 1]![best.h]!, d: best.d - 1, h: best.h }
      : null;

  return (
    <div onMouseLeave={() => setPick(null)}>
      <div>
        <div>
          <div
            className="grid gap-[2px] sm:gap-[4px]"
            style={{ gridTemplateColumns: '36px repeat(24, minmax(0, 1fr))' }}
          >
            {grid.map((row, d) => (
              <div key={d} className="contents">
                <div
                  className={`flex items-center text-[15px] ${d === topDay ? 'font-semibold text-ink' : 'text-muted'}`}
                >
                  {DAYS[d]}
                </div>
                {row.map((c, h) => {
                  // Square-root scale: one launch-day spike shouldn't make every other hour look empty.
                  const k = c.visits ? Math.min(6, Math.floor(Math.sqrt(c.visits / max) * 6.999)) : -1;
                  const isBest = best && best.d - 1 === d && best.h === h;
                  const isPick = pick?.d === d && pick.h === h;
                  return (
                    <button
                      key={h}
                      type="button"
                      onMouseEnter={() => setPick({ d, h })}
                      onClick={() => setPick({ d, h })}
                      aria-label={`${DAYS[d]} ${hourLabel(h)}: ${c.visits} visits`}
                      className="relative grid place-items-center rounded-[4px] transition-shadow duration-150 max-sm:h-[22px] sm:h-[24px] sm:rounded-[8px]"
                      style={{
                        background: k < 0 ? 'var(--hover)' : STEPS[k],
                        boxShadow: isPick ? '0 0 0 2px var(--surface), 0 0 0 3.5px var(--ink)' : undefined,
                        zIndex: isPick ? 2 : 1,
                      }}
                    >
                      {isBest && (
                        <i className="led on pointer-events-none" style={{ position: 'static', width: 5, height: 5 }} />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            <div />
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="whitespace-nowrap pt-1 text-center text-[15px] text-faint">
                {h % 6 === 0 ? hourLabel(h) : ''}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-[15px] text-ink-2">
          {shown && (
            <>
              <b className="text-ink">
                {DAYS[shown.d]} {hourLabel(shown.h)}
              </b>{' '}
              · <b className="tnum text-ink">{compact(shown.visits)}</b> visits
              {shown.revenue > 0 && (
                <b className="tnum text-money"> · {money(shown.revenue, currency, { compact: true })}</b>
              )}
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-[15px] text-muted max-sm:hidden">
          Fewer
          {STEPS.map((c) => (
            <span key={c} className="h-3 w-3 rounded-[3px]" style={{ background: c }} />
          ))}
          More
        </div>
      </div>
    </div>
  );
}
