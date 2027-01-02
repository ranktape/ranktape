import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { bucketLabel } from '../buckets';
import { partsOf, type Column, type Each } from '../columns';
import { settled } from '../motion';
import { Sign } from './Sign';
import { DimIcon } from './logos';

/**
 * Then and now in one look, with no words: what a column kept, in its own colour; what it gained, green and
 * standing on it; what it lost, an empty red outline over it. Full or empty tells the two apart for whoever
 * can't tell green from red. Point at a column, touch it, or walk to it with the arrow keys, and it says
 * itself. A logo stands on a day it made, and a column that isn't a time has its own picture under it.
 */
export function Columns({
  columns,
  each,
  hue = 'var(--d1)',
  height,
  format,
  name,
  than,
  marks,
  onPick,
}: {
  columns: Array<Column & { pic?: ReactNode; title?: string }>;
  each?: Each;
  hue?: string;
  height: number;
  format: (n: number) => string;
  /** what is counted, for a screen reader */
  name: string;
  /** what each is held against: "the week before" */
  than: string;
  /** the source that made a day, by its key */
  marks?: ReadonlyMap<string, { source: string; extra: number }>;
  onPick?: (key: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const [still] = useState(settled);
  const n = columns.length;
  const top = Math.max(1e-9, ...columns.map((c) => Math.max(c.now, c.before ?? 0)));
  // With few of them each says its number, on one line under them; with many, only the tallest does.
  const few = n <= 8;
  const tallest = columns.reduce((best, c, i) => (c.now > columns[best]!.now ? i : best), 0);
  const c = at === null ? undefined : columns[at];
  const near = (x: number) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / r.width) * n)));
  };
  const when = (x: (typeof columns)[number]) => {
    if (x.title) return x.title;
    const a = bucketLabel(x.key, each === 'hour' ? 'hour' : 'day', true);
    return x.last === x.key ? a : `${a} – ${bucketLabel(x.last, 'day')}`;
  };
  return (
    <div
      ref={box}
      className="cols"
      data-n={few ? 'few' : n <= 16 ? 'some' : 'many'}
      data-still={still || undefined}
      data-press={onPick ? '' : undefined}
      style={{ height, '--hue': hue } as CSSProperties}
      role="group"
      tabIndex={0}
      aria-label={
        c
          ? `${when(c)}: ${format(c.now)}${c.before === null ? '' : `, ${format(c.before)} ${than}`}`
          : `${name}. Use the arrow keys to read one.`
      }
      onPointerMove={(e) => setAt(near(e.clientX))}
      onPointerDown={(e) => setAt(near(e.clientX))}
      onPointerLeave={() => setAt(null)}
      onBlur={() => setAt(null)}
      // A finger on a day reads it; a mouse reads by pointing, so its press opens. A logo opens for both.
      onClick={(e) =>
        e.detail > 0 &&
        (matchMedia('(hover: hover)').matches || columns[0]?.pic) &&
        onPick?.(columns[near(e.clientX)]!.key)
      }
      onKeyDown={(e) => {
        const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (by) setAt((i) => Math.max(0, Math.min(n - 1, (i ?? (by > 0 ? -1 : n)) + by)));
        else if (e.key === 'Enter' && c) onPick?.(c.key);
        else return;
        e.preventDefault();
      }}
    >
      {columns.map((x, i) => {
        const { stayed, gained, lost } = partsOf(x);
        const mark = marks?.get(x.key);
        const h = (v: number) => `calc((100% - var(--head)) * ${(v / top).toFixed(4)})`;
        return (
          <div
            key={x.key}
            className="col"
            data-col={x.key}
            data-on={at === i || undefined}
            style={{ '--i': i } as CSSProperties}
            aria-hidden
          >
            <div className="col-stack">
              {mark && (
                <span className="col-mark" title={`${mark.source} +${mark.extra}`}>
                  <DimIcon dim="source" value={mark.source} size={few ? 18 : 15} />
                </span>
              )}
              {!mark && !few && i === tallest && x.now > 0 && !lost && <b className="tnum">{format(x.now)}</b>}
              {lost > 0 && <i className="col-lost" style={{ height: h(lost) }} />}
              {gained > 0 && <i className="col-gained" style={{ height: h(gained) }} />}
              <i className="col-stayed" data-top={gained || lost ? undefined : ''} style={{ height: h(stayed) }} />
            </div>
            {few && <b className="col-n tnum">{format(x.now)}</b>}
            {x.pic ? <span className="col-pic">{x.pic}</span> : <span className="col-label">{x.label}</span>}
          </div>
        );
      })}
      {c && at !== null && (
        <div
          className="col-tip tnum"
          style={{ '--x': `${(((at + 0.5) / n) * 100).toFixed(2)}%` } as CSSProperties}
          aria-hidden
        >
          <span className="text-muted">{when(c)}</span>
          <b>{format(c.now)}</b>
          {c.before !== null && <Sign now={c.now} before={c.before} format={format} small />}
        </div>
      )}
    </div>
  );
}
