import { useRef, useState, type CSSProperties } from 'react';
import type { DomainView } from '@ranktape/shared/src/domain';
import type { Performance } from '@ranktape/engine/performance';
import { useData } from '../api';
import { useApp } from '../context';
import { compact } from '../format';
import { usePhone } from '../media';
import { settled } from '../motion';
import { stepsOf } from '../steps';
import { Icon } from './icons';
import { Sign } from './Sign';

/**
 * The domain, week after week: a green step up or a red one down, from where the last week ended
 * (../steps.ts). Over it, its place among all websites and how far the next round mark is. A website too
 * young for steps sees the road to that mark.
 */
export function DomainSteps({ v, height, bare = false }: { v: Performance; height: number; bare?: boolean }) {
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const [still] = useState(settled);
  const { steps, low, high } = stepsOf(v.line, phone ? 12 : 26);
  const n = steps.length;
  const y = (dp: number) => ((dp - low) / (high - low)) * 100;
  const s = at === null ? undefined : steps[at];
  const day = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const reach = (x: number) => {
    const r = box.current!.getBoundingClientRect();
    setAt(Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / r.width) * n))));
  };
  return (
    <div className="steps" style={{ height }}>
      {!bare && (
        <div className="steps-facts">
          <Place />
          <NextMark v={v} />
        </div>
      )}
      {n > 1 ? (
        <div
          ref={box}
          className="steps-plot"
          data-still={still || undefined}
          role="group"
          tabIndex={0}
          aria-label={
            s
              ? `Week to ${day(s.at)}: ${s.to.toFixed(1)}, ${s.to >= s.from ? 'up' : 'down'} ${Math.abs(s.to - s.from).toFixed(1)}`
              : 'Domain Performance by week. Use the arrow keys to read one.'
          }
          onPointerMove={(e) => reach(e.clientX)}
          onPointerDown={(e) => reach(e.clientX)}
          onPointerLeave={() => setAt(null)}
          onBlur={() => setAt(null)}
          onKeyDown={(e) => {
            const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!by) return;
            setAt((i) => Math.max(0, Math.min(n - 1, (i ?? (by > 0 ? -1 : n)) + by)));
            e.preventDefault();
          }}
        >
          {steps.map((x, i) => {
            const [a, b] = [Math.min(x.from, x.to), Math.max(x.from, x.to)];
            return (
              <div
                key={x.at}
                className="step"
                data-on={at === i || undefined}
                style={{ '--i': i } as CSSProperties}
                aria-hidden
              >
                <div className="step-room">
                  <i
                    data-way={x.to > x.from ? 'up' : x.to < x.from ? 'down' : 'same'}
                    style={{ bottom: `${y(a).toFixed(2)}%`, height: `${(y(b) - y(a)).toFixed(2)}%` }}
                  />
                  {i < n - 1 && <u style={{ bottom: `${y(x.to).toFixed(2)}%` }} />}
                </div>
                <span className="col-label">{x.label}</span>
              </div>
            );
          })}
          {s && at !== null && (
            <div
              className="col-tip tnum"
              style={{ '--x': `${(((at + 0.5) / n) * 100).toFixed(2)}%` } as CSSProperties}
              aria-hidden
            >
              <span className="text-muted">{day(s.at)}</span>
              <b>{s.to.toFixed(1)}</b>
              <Sign now={s.to} before={s.from} points small />
            </div>
          )}
        </div>
      ) : (
        <Road v={v} />
      )}
    </div>
  );
}

/** Its place among all websites, and how many it passed in a week. */
function Place() {
  const { base } = useApp();
  const d = useData<DomainView>(`${base}/grow/domain`).data;
  const place = d?.domain?.now.place;
  if (!place) return <span />;
  return (
    <span className="steps-fact" title="Its place among all websites">
      <Icon name="globe" size={19} className="text-muted" />
      <b className="num">#{place.toLocaleString('en-US')}</b>
      {d!.week !== null && d!.week !== place && (
        <Sign now={d!.week} before={place} as={d!.week - place} than="places in a week" />
      )}
    </span>
  );
}

/** How far the next round mark is: people now, of the people it takes. */
export function NextMark({ v }: { v: Performance }) {
  return (
    <span className="steps-fact" title={`${v.next.people.toLocaleString('en-US')} people are ${v.next.dp}`}>
      <span className="steps-bar" aria-hidden>
        <i style={{ width: `${Math.min(100, (v.people / Math.max(1, v.next.people)) * 100).toFixed(1)}%` }} />
      </span>
      <Icon name="goals" size={18} className="text-muted" />
      <b className="num">{v.next.dp}</b>
    </span>
  );
}

/** Too young for steps: every person who came by themselves, on the way to the first round mark. */
function Road({ v }: { v: Performance }) {
  return (
    <div className="steps-road">
      <span className="num">
        {compact(v.people)}
        <span className="text-faint">/{compact(v.next.people)}</span>
      </span>
      <span className="steps-bar" aria-hidden>
        <i style={{ width: `${Math.min(100, (v.people / Math.max(1, v.next.people)) * 100).toFixed(1)}%` }} />
      </span>
    </div>
  );
}
