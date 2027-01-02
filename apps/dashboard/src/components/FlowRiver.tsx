import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { compact, money } from '../format';

/**
 * The traffic river: where visits came from (left) → how each visit ended (right). Ribbon width = visits.
 * Visits that bought are drawn in dark slate, our colour for money, over soft blue (looked around) and grey
 * (left), so the paths that pay stand out. Point at anything to follow it; click a source to see only that
 * source.
 */
export type Outcome = 'Bought' | 'Looked around' | 'Left';
export interface FlowData {
  visits: number;
  revenue: number;
  sources: Array<{ name: string; visits: number; revenue: number }>;
  pages: Array<{ name: string; visits: number; revenue: number }>;
  outcomes: Array<{ name: Outcome; visits: number; revenue: number }>;
  in: Array<{ source: string; page: string; visits: number; revenue: number }>;
  out: Array<{ page: string; outcome: Outcome; visits: number; revenue: number }>;
  /** source → how the visit ended */
  ends: Array<{ source: string; outcome: Outcome; visits: number; revenue: number }>;
}

const ENDINGS: Outcome[] = ['Bought', 'Looked around', 'Left'];
const NODE_W = 6;
const MIN_H = 3;

/**
 * How strongly each ending's ribbons show: at rest, when they're the ones you point at, and when something
 * else is.
 */
const INK: Record<Outcome, { rest: number; lit: number; dim: number; hue: string }> = {
  Bought: { rest: 0.9, lit: 1, dim: 0.2, hue: 'var(--bar-money)' },
  'Looked around': { rest: 0.17, lit: 0.42, dim: 0.05, hue: 'var(--d1)' },
  Left: { rest: 0.16, lit: 0.4, dim: 0.05, hue: 'var(--c-direct)' },
};

interface Node {
  key: string;
  name: string;
  visits: number;
  revenue: number;
  y: number;
  h: number;
}
interface Band {
  key: string;
  source: string;
  outcome: Outcome;
  visits: number;
  revenue: number;
  /** top edge where the ribbon leaves its source and where it reaches its ending */
  ya: number;
  yb: number;
  w: number;
}

function stack(
  list: Array<{ name: string; visits: number; revenue: number }>,
  k: number,
  gap: number,
  height: number,
  side: 'src' | 'end',
): Node[] {
  const hs = list.map((n) => Math.max(MIN_H, n.visits * k));
  const tall = hs.reduce((a, b) => a + b, 0) + gap * Math.max(0, list.length - 1);
  let y = Math.max(0, (height - tall) / 2);
  return list.map((n, i) => {
    const node = { key: `${side}:${n.name}`, name: n.name, visits: n.visits, revenue: n.revenue, y, h: hs[i]! };
    y += hs[i]! + gap;
    return node;
  });
}

function layout(d: FlowData, height: number) {
  const sources = d.sources.filter((s) => s.visits > 0);
  const endings = ENDINGS.flatMap((name) => d.outcomes.filter((o) => o.name === name && o.visits > 0));
  const total = Math.max(
    1,
    sources.reduce((s, n) => s + n.visits, 0),
  );
  const gapL = sources.length > 6 ? 7 : 9;
  const gapR = 18;
  // One scale for both sides, so a ribbon is equally thick where it leaves and where it arrives.
  const room = (n: number, gap: number) => height - gap * Math.max(0, n - 1) - MIN_H * n;
  const k = Math.max(0, Math.min(room(sources.length, gapL), room(endings.length, gapR)) / total);
  const left = stack(sources, k, gapL, height, 'src');
  const right = stack(endings, k, gapR, height, 'end');

  // Ribbons leave a source in ending order and reach an ending in source order, so none cross inside a node.
  const at = new Map(d.ends.map((e) => [`${e.source}\u0000${e.outcome}`, e]));
  const outY = new Map(left.map((n) => [n.name, n.y + (n.h - n.visits * k) / 2]));
  const inY = new Map(right.map((n) => [n.name, n.y + (n.h - n.visits * k) / 2]));
  const bands: Band[] = [];
  for (const s of left) {
    for (const o of ENDINGS) {
      const e = at.get(`${s.name}\u0000${o}`);
      if (!e || e.visits <= 0 || !inY.has(o)) continue;
      const w = e.visits * k;
      const ya = outY.get(s.name)!;
      const yb = inY.get(o)!;
      outY.set(s.name, ya + w);
      inY.set(o, yb + w);
      bands.push({
        key: `${s.name}>${o}`,
        source: s.name,
        outcome: o,
        visits: e.visits,
        revenue: e.revenue,
        ya,
        yb,
        w,
      });
    }
  }
  return { left, right, bands };
}

/** Label centres pushed apart just enough that two never overlap (small sources sit close together). */
function spread(centres: number[], gap: number, height: number): number[] {
  const out = [...centres];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! + gap);
  const last = out.length - 1;
  if (last >= 0 && out[last]! > height - gap / 2) {
    out[last] = height - gap / 2;
    for (let i = last - 1; i >= 0; i--) out[i] = Math.min(out[i]!, out[i + 1]! - gap);
  }
  return out;
}

function curve(x0: number, y0: number, x1: number, y1: number): string {
  const m = (x0 + x1) / 2;
  return `M${x0},${y0}C${m},${y0} ${m},${y1} ${x1},${y1}`;
}

const pct = (n: number, of: number) => {
  const v = (n / Math.max(1, of)) * 100;
  return `${v > 0 && v < 1 ? v.toFixed(1) : Math.round(v)}%`;
};

export function FlowRiver({
  data,
  currency,
  icon,
  onPickSource,
  hue = () => 'var(--d1)',
  height = 320,
}: {
  data: FlowData;
  currency: string;
  icon?: (source: string) => ReactNode;
  onPickSource?: (source: string) => void;
  /** the colour of the way people came, as on every other screen */
  hue?: (source: string) => string;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const touch = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => el.clientWidth && setWidth(Math.round(el.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const narrow = width < 640;
  /** "Looked around" is wider than the room beside the river on a phone, so there it is one word everywhere. */
  const word = (o: string) => (narrow && o === 'Looked around' ? 'Browsed' : o);
  const padL = narrow ? 124 : 228;
  const padR = narrow ? 100 : 236;
  const xa = padL;
  const xb = Math.max(padL + 48, width - padR - NODE_W);
  const { left, right, bands } = useMemo(() => layout(data, height), [data, height]);
  const leftY = useMemo(
    () =>
      spread(
        left.map((n) => n.y + n.h / 2),
        narrow ? 24 : 27,
        height,
      ),
    [left, narrow, height],
  );
  const rightY = useMemo(
    () =>
      spread(
        right.map((n) => n.y + n.h / 2),
        narrow ? 40 : 30,
        height,
      ),
    [right, narrow, height],
  );

  // What's lit: a source or an ending lights its own ribbons and the nodes at their other ends.
  const lit = useMemo(() => {
    if (!focus) return null;
    const s = new Set<string>([focus]);
    for (const b of bands) {
      if (focus === b.key || focus === `src:${b.source}` || focus === `end:${b.outcome}`) {
        s.add(b.key);
        s.add(`src:${b.source}`);
        s.add(`end:${b.outcome}`);
      }
    }
    return s;
  }, [focus, bands]);
  const on = (key: string) => !lit || lit.has(key);
  // Ink ribbons on top of grey ones, and whatever you point at on top of everything.
  const drawn = useMemo(
    () =>
      [...bands].sort(
        (a, b) =>
          (lit?.has(a.key) ? 2 : 0) +
          (a.outcome === 'Bought' ? 1 : 0) -
          ((lit?.has(b.key) ? 2 : 0) + (b.outcome === 'Bought' ? 1 : 0)),
      ),
    [bands, lit],
  );

  const canPick = (name: string) => Boolean(onPickSource) && name !== 'Other';
  const pickSource = (key: string, name: string) => {
    // Mouse: pointing shows the numbers, a click filters. Touch: the first tap shows them, a second one
    // filters.
    if (touch.current && focus !== key) return setFocus(key);
    if (canPick(name)) onPickSource!(name);
  };

  const detail = (): ReactNode => {
    const total = data.visits;
    const bought = data.outcomes.find((o) => o.name === 'Bought');
    if (focus?.startsWith('src:')) {
      const n = left.find((x) => x.key === focus);
      if (!n) return null;
      const mine = bands.filter((b) => b.source === n.name);
      const of = (o: Outcome) => mine.find((b) => b.outcome === o)?.visits ?? 0;
      return (
        <>
          <span className="inline-flex items-center gap-2">
            {icon?.(n.name)}
            <b className="text-ink">{n.name}</b>
          </span>
          <span>
            <b className="tnum text-ink">{compact(n.visits)}</b> visits · {pct(n.visits, total)} of all
          </span>
          <span className="tnum">
            {ENDINGS.filter((o) => right.some((r) => r.name === o)).map((o, i) => (
              <span key={o}>
                {i > 0 && ' · '}
                <b className="text-ink">{pct(of(o), n.visits)}</b> {word(o).toLowerCase()}
              </span>
            ))}
          </span>
          {n.revenue > 0 && <b className="tnum text-ink">{money(n.revenue, currency, { compact: true })}</b>}
          {canPick(n.name) && (
            <button
              type="button"
              onClick={() => onPickSource!(n.name)}
              className="press ml-auto rounded-lg px-2 py-1 text-[15px] font-medium text-ink hover:bg-hover"
            >
              See only {n.name} →
            </button>
          )}
        </>
      );
    }
    if (focus?.startsWith('end:')) {
      const n = right.find((x) => x.key === focus);
      if (!n) return null;
      const top = bands.filter((b) => b.outcome === n.name).sort((a, b) => b.visits - a.visits)[0];
      return (
        <>
          <b className="text-ink">{word(n.name)}</b>
          <span>
            <b className="tnum text-ink">{compact(n.visits)}</b> visits · {pct(n.visits, total)}
          </span>
          {n.revenue > 0 && <b className="tnum text-ink">{money(n.revenue, currency, { compact: true })}</b>}
          {top && (
            <span className="inline-flex items-center gap-1.5">
              most from {icon?.(top.source)}
              <b className="text-ink">{top.source}</b> ({pct(top.visits, n.visits)})
            </span>
          )}
        </>
      );
    }
    const band = focus ? bands.find((b) => b.key === focus) : undefined;
    if (band) {
      const src = left.find((x) => x.name === band.source);
      return (
        <>
          <span className="inline-flex items-center gap-2">
            {icon?.(band.source)}
            <b className="text-ink">{band.source}</b>
            <span className="text-faint">→</span>
            <b className="text-ink">{word(band.outcome)}</b>
          </span>
          <span>
            <b className="tnum text-ink">{compact(band.visits)}</b> visits · {pct(band.visits, src?.visits ?? total)} of{' '}
            {band.source}
          </span>
          {band.revenue > 0 && <b className="tnum text-ink">{money(band.revenue, currency, { compact: true })}</b>}
        </>
      );
    }
    // Nothing pointed at: the one thing worth knowing. Which source turns visits into buyers best?
    const big = left.filter((n) => n.name !== 'Other' && n.visits >= Math.max(20, total * 0.03));
    if (bought && bought.visits > 0 && big.length > 1) {
      const rate = (n: Node) =>
        (bands.find((b) => b.source === n.name && b.outcome === 'Bought')?.visits ?? 0) / n.visits;
      const best = big.reduce((a, b) => (rate(b) > rate(a) ? b : a));
      if (rate(best) > 0) {
        return (
          <>
            <span className="inline-flex items-center gap-2">
              {icon?.(best.name)}
              <b className="text-ink">{best.name}</b>
            </span>
            <span>
              sells best: <b className="tnum text-ink">{pct(rate(best) * best.visits, best.visits)}</b> of its visits
              bought, vs {pct(bought.visits, total)} overall
            </span>
          </>
        );
      }
    }
    return (
      <span>
        <b className="tnum text-ink">{compact(total)}</b> visits from <b className="tnum text-ink">{left.length}</b>{' '}
        sources
      </span>
    );
  };

  return (
    <div onMouseLeave={() => setFocus(null)}>
      <div ref={box} className="relative w-full select-none" style={{ height }}>
        {width > 0 && (
          <>
            <svg
              width={width}
              height={height}
              className="river-draw absolute inset-0 block overflow-visible"
              role="img"
              aria-label={`Where ${data.visits} visits came from and how they ended`}
            >
              {drawn.map((b) => {
                const t = INK[b.outcome];
                return (
                  <path
                    key={b.key}
                    d={curve(xa + NODE_W, b.ya + b.w / 2, xb, b.yb + b.w / 2)}
                    style={{
                      fill: 'none',
                      stroke: t.hue,
                      strokeWidth: Math.max(1, b.w),
                      strokeOpacity: !lit ? t.rest : lit.has(b.key) ? t.lit : t.dim,
                    }}
                    pointerEvents="stroke"
                    className="cursor-pointer transition-[stroke-opacity] duration-200"
                    onMouseEnter={() => setFocus(b.key)}
                    onClick={() => setFocus(b.key)}
                  />
                );
              })}
              {left.map((n) => (
                <rect
                  key={n.key}
                  x={xa}
                  y={n.y}
                  width={NODE_W}
                  height={n.h}
                  rx={Math.min(3, n.h / 2)}
                  style={{ fill: hue(n.name) }}
                  opacity={on(n.key) ? 1 : 0.3}
                  className="transition-opacity duration-200"
                />
              ))}
              {right.map((n) => (
                <rect
                  key={n.key}
                  x={xb}
                  y={n.y}
                  width={NODE_W}
                  height={n.h}
                  rx={Math.min(3, n.h / 2)}
                  style={{ fill: INK[n.name as Outcome].hue }}
                  opacity={on(n.key) ? 1 : 0.3}
                  className="transition-opacity duration-200"
                />
              ))}
            </svg>

            {left.map((n, i) => (
              <button
                key={n.key}
                type="button"
                onPointerDown={(e) => (touch.current = e.pointerType !== 'mouse')}
                onMouseEnter={() => setFocus(n.key)}
                onFocus={() => setFocus(n.key)}
                onClick={() => pickSource(n.key, n.name)}
                className={`river-label absolute left-0 flex h-[26px] items-center justify-end gap-2 rounded-lg pl-1 pr-2.5 text-[15px] transition-[opacity,background-color] duration-200 ${canPick(n.name) ? 'hover:bg-hover' : 'cursor-default'}`}
                style={{ top: leftY[i], width: padL - 6, transform: 'translateY(-50%)', opacity: on(n.key) ? 1 : 0.35 }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {icon?.(n.name)}
                  <span className="truncate font-medium text-ink">{n.name}</span>
                </span>
                {!narrow && <span className="tnum shrink-0 text-muted">{compact(n.visits)}</span>}
              </button>
            ))}

            {right.map((n, i) => (
              <div
                key={n.key}
                onMouseEnter={() => setFocus(n.key)}
                onClick={() => setFocus(n.key)}
                className={`river-label absolute flex cursor-default text-[15px] transition-opacity duration-200 ${narrow ? 'flex-col leading-tight' : 'items-baseline gap-2'}`}
                style={{
                  top: rightY[i],
                  left: xb + NODE_W + 12,
                  transform: 'translateY(-50%)',
                  opacity: on(n.key) ? 1 : 0.35,
                  animationDelay: '0.35s',
                }}
              >
                <span className="whitespace-nowrap font-semibold text-ink">{word(n.name)}</span>
                <span className="tnum whitespace-nowrap text-ink-2">
                  {pct(n.visits, data.visits)}
                  {n.revenue > 0 && (
                    <span className="text-muted"> · {money(n.revenue, currency, { compact: true })}</span>
                  )}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="mt-5 flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-1 pt-3.5 text-[15px] text-ink-2">
        {detail()}
      </div>
    </div>
  );
}
