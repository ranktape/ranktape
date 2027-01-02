import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { placeTicks, strengthTicks, type Tick } from '@ranktape/shared/src/tape';
import { SiteIcon } from '../../components/logos';
import { settled } from '../../motion';
import { rows } from './tapeMarks';
import { useWidth } from './trafficKit';

/**
 * The web as a tape measure, pulled out as far as this domain reaches. It is printed on both edges as a real
 * one is: how strong along the lower edge, the place among all websites along the upper. Rivals stand over it
 * where they reach. Point at a place that could link here and the tape pulls out to where that link would
 * bring it, in green, before anybody has lifted a finger.
 */

export interface OnTape {
  key: string;
  name: string;
  host: string;
  /** 0 to 100 */
  at: number;
  you?: boolean;
  /** read out, and shown when it is pointed at */
  says: string;
}

const HIGH = 60;
const LANE = 34;

/**
 * How far "place" and "strength" reach, printed at the start of each edge: no number stands on them, and no
 * long line.
 */
const WORD = { upper: 54, lower: 76 };

/** Short lines from an edge inward: one path for each length, so a tape is three shapes and not two hundred. */
const lines = (ticks: Tick[], px: number, size: 0 | 1 | 2, upper: boolean) => {
  const long = [5, 9, 16][size]!;
  const word = upper ? WORD.upper : WORD.lower;
  return ticks
    .filter((t) => (t.at * px < word ? 0 : t.size) === size)
    .map((t) => `M${(t.at * px).toFixed(1)} ${upper ? 0 : HIGH}v${upper ? long : -long}`)
    .join('');
};

/** `ends`: where the tape ends, in pixels. A number the end would run through isn't printed. */
function Print({
  px,
  of,
  to,
  ends,
  className,
}: {
  px: number;
  of: number;
  to: number;
  ends: number[];
  className: string;
}) {
  const [up, low] = useMemo(() => [placeTicks(of, to), strengthTicks(to, px < 5 ? 5 : 1)], [of, to, px]);
  const clear = (t: Tick) => !ends.some((x) => x > t.at * px && x < t.at * px + 8 + t.label!.length * 9);
  return (
    <svg width={px * to} height={HIGH} className={className} aria-hidden>
      {([0, 1, 2] as const).map((s) => (
        <path key={s} d={lines(up, px, s, true) + lines(low, px, s, false)} strokeWidth={s === 2 ? 1.5 : 1} />
      ))}
      {up
        .filter((t) => t.label && t.at * px > WORD.upper && clear(t))
        .map((t) => (
          <text key={t.label} x={t.at * px + 6} y={16}>
            {t.label}
          </text>
        ))}
      {low
        .filter((t) => t.label && t.at < to && t.at * px > WORD.lower && clear(t))
        .map((t) => (
          <text key={t.label} x={t.at * px + 6} y={HIGH - 6}>
            {t.label}
          </text>
        ))}
      <text x={12} y={16} className="dt-unit">
        place
      </text>
      <text x={12} y={HIGH - 6} className="dt-unit">
        strength
      </text>
    </svg>
  );
}

export function Tape({
  of,
  to,
  you,
  was,
  marks,
  ghost,
  looked,
  onLook,
  busy,
  pull,
  foot,
  label,
}: {
  of: number;
  /** how much of it is on the table, 0 to 100 */
  to: number;
  /** 0 to 100; null when nobody links here yet */
  you: number | null;
  /** where the map before had it */
  was?: number | null;
  marks: OnTape[];
  /** where a link would bring it */
  ghost: { at: number; says: string } | null;
  looked: string | null;
  onLook: (key: string | null) => void;
  /** its place is being worked out */
  busy?: boolean;
  /** pull it out now, also when the screen has long been there: this place is news */
  pull?: boolean;
  /** what stands under it while nothing is pointed at */
  foot?: ReactNode;
  label: string;
}) {
  const [box, width] = useWidth<HTMLDivElement>(1200);
  const px = width / to;
  const narrow = width < 480;
  // On the first screen the tape is pulled out; later it only moves when the place does (motion.ts).
  const [out, setOut] = useState(() => !pull && settled());
  useEffect(() => {
    if (out) return;
    const t = requestAnimationFrame(() => requestAnimationFrame(() => setOut(true)));
    return () => cancelAnimationFrame(t);
  }, [out]);
  const seats = useMemo(
    () =>
      rows(
        [...marks]
          .sort((a, b) => Number(Boolean(b.you)) - Number(Boolean(a.you)) || b.at - a.at)
          .map((m) => ({
            key: m.key,
            x: m.at * px,
            left: 15,
            right: narrow && !m.you ? 15 : 22 + m.name.length * 8.4,
          })),
        width,
        narrow ? 4 : 14,
      ),
    [marks, px, width, narrow],
  );
  const lanes = Math.max(1, ...[...seats.values()].map((s) => s.row + 1));
  const at = (out && you) || 0;
  const reached = Math.max(at, out && ghost ? ghost.at : 0);
  const seen = marks.find((m) => m.key === looked) ?? null;
  const reading = seen ? { at: seen.at, says: seen.says } : ghost;
  // It hangs from its mark, on the side with room, and never leaves the tape.
  const long = (reading?.says.length ?? 0) * 8.2;
  const from = reading
    ? Math.max(0, Math.min(width - long, reading.at * px - (reading.at * px > width / 2 ? long - 3 : 0)))
    : 0;
  const x = (v: number) => `${(v * px).toFixed(1)}px`;
  const ends = [at * px, reached * px];
  return (
    <div
      ref={box}
      className="dt"
      role="img"
      aria-label={label}
      style={{ '--top': `${lanes * LANE + 8}px`, '--at': x(at), '--to': x(reached) } as CSSProperties}
      data-busy={busy || undefined}
      data-pull={pull || undefined}
    >
      {marks.map((m) => {
        const seat = seats.get(m.key)!;
        const high = seat.row * LANE;
        return (
          <button
            key={m.key}
            type="button"
            tabIndex={-1}
            className="dt-mark"
            data-you={m.you || undefined}
            data-on={looked === m.key || undefined}
            style={
              {
                insetInlineStart: x(m.at),
                bottom: `calc(100% - var(--top) + ${high + 8}px)`,
                '--stem': `${high + 8}px`,
                '--shift': `${seat.shift}px`,
              } as CSSProperties
            }
            onMouseEnter={() => !m.you && onLook(m.key)}
            onMouseLeave={() => onLook(null)}
            onClick={() => !m.you && onLook(looked === m.key ? null : m.key)}
          >
            <span className={`race-face ${m.you ? 'race-you' : ''}`} style={{ width: 26, height: 26 }}>
              <SiteIcon domain={m.host} size={16} />
            </span>
            {(!narrow || m.you) && <span className="dt-name">{m.name}</span>}
          </button>
        );
      })}
      <div className="dt-bench">
        <Print px={px} of={of} to={to} ends={ends} className="dt-print" />
        <div className="dt-more">
          <Print px={px} of={of} to={to} ends={ends} className="dt-print" />
        </div>
        <div className="dt-blade">
          <Print px={px} of={of} to={to} ends={ends} className="dt-print" />
        </div>
        {was !== null && was !== undefined && you !== null && Math.abs(was - you) * px > 5 && (
          <i className="dt-was" style={{ insetInlineStart: x(was) }} title="Where the map before had you" />
        )}
        {reached > at && <i className="dt-hook dt-hook-more" />}
        {you !== null && <i className="dt-hook" />}
      </div>
      <p className="dt-says" data-more={!seen || undefined}>
        {!reading && foot && <span className="dt-foot">{foot}</span>}
        {reading && (
          <span
            key={seen?.key ?? 'more'}
            style={
              reading.at * px > width / 2 && from > 0
                ? { insetInlineEnd: `calc(100% - ${x(reading.at)} - 3px)` }
                : { insetInlineStart: from }
            }
          >
            {reading.says}
          </span>
        )}
      </p>
    </div>
  );
}
