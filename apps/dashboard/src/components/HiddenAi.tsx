import { useEffect, useRef, useState } from 'react';
import type { Hidden } from '@ranktape/shared';
import { answered, useData } from '../api';
import { useApp } from '../context';
import { agoShort, compact } from '../format';
import { useInOrderReady } from '../inOrder';
import { navigate, statsQuery } from '../router';
import { CountUp } from './kit';
import { BrandIcon, LogoTile, hasBrand } from './logos';
import { Icon } from './icons';
import { InfoTip } from './ui';

/**
 * Visits an AI sent that name nobody (packages/shared/src/hidden.ts): one answer for the AI screen and the
 * Sources ring. It reads every visit and every AI read of the dates, so where it is only a side note it is
 * asked for once someone has stayed `stayMs` on the screen, never by passing through. Answered before, it
 * shows at once.
 */
export function useHidden(stayMs = 0): { hidden: Hidden | null; settled: boolean } {
  const { base, route, isShare } = useApp();
  // A shared dashboard shows totals, not single visits.
  const url = isShare ? null : `${base}/ai/hidden?${statsQuery(route)}`;
  const [stayed, setStayed] = useState(stayMs === 0);
  useEffect(() => {
    if (stayed) return;
    const t = setTimeout(() => setStayed(true), stayMs);
    return () => clearTimeout(t);
  }, [stayed, stayMs]);
  const q = useData<Hidden>(url && (stayed || answered(url)) ? url : null, 300_000);
  return { hidden: q.data, settled: !url || Boolean(q.data || q.error) };
}

const AppMark = ({ name, size }: { name: string; size: number }) =>
  hasBrand(name) ? <BrandIcon name={name} size={size} /> : <Icon name="ai" size={size} />;

/**
 * The minutes around the moment an AI opened a page, like a sheet of paper with a crease in the middle. Left:
 * people who landed on that page before. Right: after. The left half folds over the right one; by chance they
 * would match, and what sticks out is who the answer sent. Press it to fold it again.
 */
function Fold({ h, app }: { h: Hidden; app: string }) {
  const box = useRef<HTMLButtonElement>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || turn) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setTurn(1), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, [turn]);
  const max = Math.max(...h.afterBins, ...h.beforeBins, 1);
  const tall = (n: number) => `${Math.max(n ? 2 : 0, (n / max) * 100)}%`;
  const left = [...h.beforeBins].reverse();
  const extra = Math.max(0, h.after - h.before);
  return (
    <div className="min-w-0">
      <button
        ref={box}
        type="button"
        onClick={() => setTurn((n) => n + 1)}
        className="fold"
        data-go={turn > 0 || undefined}
        aria-label={`In the ${h.minutes} minutes before an AI opened a page, ${h.before} people landed on it with no clue. In the ${h.minutes} minutes after, ${h.after}. That is ${extra} more.`}
      >
        <span className="fold-half">
          {left.map((n, i) => (
            <i key={i} className="fold-chance" style={{ height: tall(n) }} />
          ))}
        </span>
        <span className="fold-crease" />
        <span className="fold-half">
          {h.afterBins.map((n, i) => (
            <i
              key={i}
              className={n > h.beforeBins[i]! ? 'fold-after' : 'fold-after fold-even'}
              style={{ height: tall(n) }}
            >
              <i
                className="fold-chance fold-under"
                key={turn}
                style={{ height: n ? `${Math.min(100, (h.beforeBins[i]! / n) * 100)}%` : 0 }}
              />
            </i>
          ))}
        </span>
        {turn > 0 && (
          <span key={turn} className="fold-half fold-page" aria-hidden="true">
            {left.map((n, i) => (
              <i key={i} className="fold-chance" style={{ height: tall(n) }} />
            ))}
          </span>
        )}
      </button>
      <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[15px] text-muted">
        <span>−{h.minutes} min</span>
        <span className="flex items-center gap-1.5">
          <AppMark name={app} size={15} /> opens it
        </span>
        <span className="text-right">+{h.minutes} min</span>
      </div>
    </div>
  );
}

export function HiddenAi({ top }: { top: string }) {
  const { hidden: h, settled } = useHidden();
  // The cards under it wait for this answer (it often shows nothing), so none of them is pushed down
  // (inOrder.tsx).
  useInOrderReady(settled);
  // Nothing found, too early to say, or something else could explain it: no card. A tool that guesses is
  // worse than none.
  if (!h || h.state !== 'found' || !h.estimate) return null;
  return (
    <section className="card rise p-5" style={{ '--i': 2 } as React.CSSProperties}>
      <div className="grid grid-cols-1 items-center gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1 card-h">
            Sent by AI, without saying so
            <InfoTip side="left">
              When someone asks an AI, it opens your page right then. If more people land on that page just after than
              just before, the answer sent them. They stay in Direct in every other number: this is an estimate.
            </InfoTip>
          </h3>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3">
            <span className="num text-[44px] sm:text-[52px]">
              <span className="text-muted">≈</span>
              <CountUp value={h.estimate.likely} format={compact} />
            </span>
            <span
              className="tnum text-[16px] text-muted"
              title={`Likely between ${compact(h.estimate.low)} and ${compact(h.estimate.high)}${h.scaled ? '' : ', and that is only those we can match'}`}
            >
              {compact(h.estimate.low)}–{compact(h.estimate.high)}
            </span>
          </div>
        </div>
        <Fold h={h} app={top || h.visits[0]?.app || ''} />
      </div>
      {h.visits.length > 0 && (
        <ul className="mt-4 grid grid-cols-1 gap-x-6 md:grid-cols-2">
          {h.visits.slice(0, 4).map((v) => (
            <li key={v.session}>
              <button
                type="button"
                onClick={() => navigate({ view: 'visitors', params: { session: v.session } })}
                title={`${v.app} opened ${v.path}, and ${v.minutes} min later this person landed on it. ${Math.round(v.chance * 100)} in 100 like this came from the answer.`}
                className="press flex h-12 w-full items-center gap-3 rounded-[12px] px-1 text-left hover:bg-hover"
              >
                <LogoTile size={30} className="rounded-[10px]">
                  <AppMark name={v.app} size={15} />
                </LogoTile>
                <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{v.path}</span>
                <span className="tnum shrink-0 text-[15px] font-medium">{Math.round(v.chance * 100)}%</span>
                <span className="tnum w-[34px] shrink-0 text-right text-[15px] text-muted">{agoShort(v.at)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
