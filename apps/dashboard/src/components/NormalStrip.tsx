import type { CSSProperties } from 'react';
import { judge, type NormalAnswer, type PulseMetric } from '@ranktape/shared';
import { normalSentence, normalWords, stripLayout } from '../normal';

/** Room for today's dot (9px) at either end of the line. */
const PAD = 5;
const at = (f: number) => `calc(${PAD}px + (100% - ${2 * PAD}px) * ${f})`;

/**
 * Long words need this much room beside the dots; below it, one word. Whole class names, so Tailwind finds
 * them.
 */
const SHORT: Record<string, string> = { high: '@min-[11.5rem]:hidden', low: '@min-[11.5rem]:hidden' };
const LONG: Record<string, string> = { high: 'hidden @min-[11.5rem]:inline', low: 'hidden @min-[11.5rem]:inline' };

/**
 * Is today normal? Under a number on Home: the same number in the site's last comparable periods as small
 * dots on one line (left is less, right is more), the range most of them fell in behind them, today's dot on
 * top, and one word. Today's dot is the number printed above it (`value`, from the overview), so the two can
 * never disagree; the past and the band come from the server (api/normal.ts). It draws once (the past fills
 * in from the left, then the band, then today) and doesn't move after that.
 */
export function NormalStrip({
  a,
  m,
  value,
  format,
  soFar,
}: {
  a: NormalAnswer;
  m: PulseMetric;
  value: number | null;
  format: (v: number) => string;
  soFar: boolean;
}) {
  const s = a.strips[m];
  if (!a.like || !s) return null;
  const range = s.low !== null && s.high !== null ? { low: s.low, high: s.high } : null;
  const j = judge(value, s.past, range);
  const g = stripLayout(s.past, value, s.low, s.high);
  const words = normalWords(j.word, a.like, a.weekday);
  const said = normalSentence(
    { ...j, past: s.past.length, low: s.low, high: s.high },
    a.like,
    a.weekday,
    format,
    soFar,
  );
  const tone = j.word === 'high' || j.word === 'low' ? 'font-medium text-ink-2' : 'text-muted';
  return (
    <div
      className="@container flex h-5 min-w-0 items-center gap-2"
      role="img"
      aria-label={said}
      title={said}
      data-normal={m}
      data-word={j.word}
    >
      <div className="relative h-3 min-w-0 flex-1" aria-hidden>
        {g.band && (
          <span
            data-band
            className="ns-band absolute inset-y-0 rounded-full bg-grid"
            style={{
              left: `calc(${at(g.band[0])} - 3px)`,
              width: `calc((100% - ${2 * PAD}px) * ${g.band[1] - g.band[0]} + 6px)`,
            }}
          />
        )}
        {g.dots.map((f, i) => (
          <span
            key={i}
            data-dot
            className="ns-dot absolute top-1/2 -ml-[2.5px] -mt-[2.5px] size-[5px] rounded-full bg-muted"
            style={{ left: at(f), opacity: 0.4, '--i': g.order[i] } as CSSProperties}
          />
        ))}
        {g.now !== null && (
          <span
            data-now
            className="ns-now absolute top-1/2 -ml-[4.5px] -mt-[4.5px] size-[9px] rounded-full bg-ink"
            style={{ left: at(g.now), boxShadow: '0 0 0 2px var(--surface)' }}
          />
        )}
      </div>
      {words && (
        <span data-said className={`shrink-0 whitespace-nowrap text-[15px] leading-5 ${tone}`}>
          {words.short === words.long ? (
            words.long
          ) : (
            <>
              <span className={SHORT[j.word]}>{words.short}</span>
              <span className={LONG[j.word]}>{words.long}</span>
            </>
          )}
        </span>
      )}
    </div>
  );
}
