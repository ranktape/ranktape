import { useMemo, useState, type CSSProperties } from 'react';
import { shortDate as shortMs } from '../../format';

const shortDate = (date: string) => shortMs(Date.parse(`${date}T12:00:00Z`));

/**
 * The AI shelf: who ChatGPT, Gemini and Google AI Mode named for the questions this site watches, day by day,
 * as the share of answers that named each product. The site is always the green line, even at zero: that gap
 * is the story. Others are greys, named at the end of their line, so no name relies on colour alone.
 */

export interface AiShelfData {
  on: boolean;
  max: number;
  watching: Array<{
    question: string;
    waits: boolean;
    engines: Array<{ engine: string; label: string; everyDays: number; lastAt: number | null }>;
  }>;
  names: Array<{ name: string; you: boolean }>;
  days: Array<{ date: string; asked: number; counts: number[] }>;
  mostPerDayUsd: number;
}

const OTHER_INKS = ['var(--c-mail)', 'var(--c-social)', 'var(--c-direct)', 'var(--prev)'];
const DAY = 86_400_000;

/**
 * Every date from the first answer to the last, so a weekly question leaves a gap instead of squeezing the
 * line.
 */
function dateRange(first: string, last: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`) && out.length < 120; t += DAY)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export function AiShelfChart({ shelf }: { shelf: AiShelfData }) {
  const [at, setAt] = useState<number | null>(null);
  const dates = useMemo(
    () => (shelf.days.length ? dateRange(shelf.days[0]!.date, shelf.days[shelf.days.length - 1]!.date) : []),
    [shelf.days],
  );
  const byDate = useMemo(() => new Map(shelf.days.map((d) => [d.date, d])), [shelf.days]);
  if (!dates.length) return null;
  const x = (i: number) => (dates.length === 1 ? 50 : (i / (dates.length - 1)) * 100);
  const y = (share: number) => 100 - share * 100;
  const series = shelf.names.map((n, s) => {
    const pts = dates.flatMap((date, i) => {
      const d = byDate.get(date);
      return d && d.asked ? [{ i, share: (d.counts[s] ?? 0) / d.asked }] : [];
    });
    return {
      ...n,
      ink: n.you ? 'var(--d1)' : OTHER_INKS[(s - 1) % OTHER_INKS.length]!,
      pts,
      last: pts[pts.length - 1]?.share ?? 0,
    };
  });
  // End labels can't sit on top of each other: nudge them apart, keeping their order.
  const labels = [...series].sort((a, b) => b.last - a.last).map((s) => ({ s, top: y(s.last) }));
  for (let i = 1; i < labels.length; i++) labels[i]!.top = Math.max(labels[i]!.top, labels[i - 1]!.top + 12);
  const hover = at !== null ? byDate.get(dates[at]!) : undefined;
  return (
    <div className="mt-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
        <div className="relative my-2 h-[150px] sm:h-[200px]" onMouseLeave={() => setAt(null)}>
          <svg
            className="absolute inset-0 h-full w-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            role="img"
            aria-label="Share of AI answers that named each product, day by day"
          >
            {[0, 50, 100].map((g) => (
              <line
                key={g}
                x1={0}
                x2={100}
                y1={g}
                y2={g}
                stroke="var(--grid)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {[...series]
              .reverse()
              .map((s) =>
                s.pts.length > 1 ? (
                  <polyline
                    key={s.name}
                    points={s.pts.map((p) => `${x(p.i)},${y(p.share)}`).join(' ')}
                    fill="none"
                    stroke={s.ink}
                    strokeWidth={s.you ? 3 : 2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                    className="t-grow"
                  />
                ) : null,
              )}
            {at !== null && (
              <line
                x1={x(at)}
                x2={x(at)}
                y1={0}
                y2={100}
                stroke="var(--axis)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {series.flatMap((s) =>
            s.pts
              .filter((p) => s.pts.length === 1 || p.i === at || p === s.pts[s.pts.length - 1])
              .map((p) => (
                <span
                  key={`${s.name}-${p.i}`}
                  className="pointer-events-none absolute h-[10px] w-[10px] -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={
                    {
                      left: `${x(p.i)}%`,
                      top: `${y(p.share)}%`,
                      background: s.ink,
                      boxShadow: '0 0 0 2px var(--surface)',
                    } as CSSProperties
                  }
                />
              )),
          )}
          <div className="absolute inset-0 flex">
            {dates.map((date, i) => (
              <button
                key={date}
                type="button"
                className="h-full flex-1 cursor-default"
                aria-label={shortDate(date)}
                onMouseEnter={() => setAt(i)}
                onFocus={() => setAt(i)}
              />
            ))}
          </div>
          {hover && at !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 min-w-[180px] rounded-xl border border-[var(--border-strong)] bg-[var(--raised)] p-3 text-[15px] shadow-lg"
              style={{ left: `${Math.min(70, x(at))}%` }}
            >
              <div className="mb-1 font-medium">{shortDate(dates[at]!)}</div>
              {series.map((s, i) => (
                <div key={s.name} className="flex items-center justify-between gap-4">
                  <span className="flex items-center gap-2">
                    <span className="inline-block h-[3px] w-3 rounded" style={{ background: s.ink }} />
                    {s.name}
                  </span>
                  <span className="tnum text-muted">
                    {hover.counts[i] ?? 0} of {hover.asked}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <ul className="order-last flex flex-wrap gap-x-5 gap-y-1 sm:hidden">
          {[...series]
            .sort((a, b) => b.last - a.last)
            .map((s) => (
              <li
                key={s.name}
                className={`flex min-w-0 items-center gap-2 text-[15px] ${s.you ? 'font-semibold' : 'text-muted'}`}
              >
                <span className="h-[10px] w-[10px] shrink-0 rounded-full" style={{ background: s.ink }} />
                <span className="truncate">{s.you ? 'You' : s.name}</span>
                <span className="tnum">{Math.round(s.last * 100)}%</span>
              </li>
            ))}
        </ul>
        <div className="relative my-2 max-sm:hidden">
          {labels.map(({ s, top }) => (
            <span
              key={s.name}
              className={`absolute left-0 flex max-w-full -translate-y-1/2 items-center gap-2 text-[15px] ${s.you ? 'font-semibold' : 'text-muted'}`}
              style={{ top: `${Math.min(100, top)}%` }}
            >
              <span className="inline-block h-[3px] w-3 shrink-0 rounded" style={{ background: s.ink }} />
              <span className="truncate" title={s.name}>
                {s.you ? 'You' : s.name}
              </span>
              <span className="tnum shrink-0">{Math.round(s.last * 100)}%</span>
            </span>
          ))}
        </div>
      </div>
      <div className="flex justify-between text-[15px] text-muted sm:pr-[192px]">
        <span>{shortDate(dates[0]!)}</span>
        {dates.length > 1 && <span>{shortDate(dates[dates.length - 1]!)}</span>}
      </div>
    </div>
  );
}
