import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { compact, timeAgo } from '../format';
import { jobFor, type Ghosts } from '../ghosts';
import { useInOrderReady } from '../inOrder';
import { statsQuery } from '../router';
import { CountUp } from './kit';
import { Icon } from './icons';
import { BrandIcon, hasBrand } from './logos';
import { AskAiButton } from './setup';
import { InfoTip, Short, Status } from './ui';

/**
 * Pages AI thinks you have. The dashed address isn't there; the line runs to the page it was meant to be. A
 * dash with nothing at the end is a page people expect and don't find.
 */
export function GhostPages() {
  const { base, route, site, canEdit } = useApp();
  const q = useData<Ghosts>(`${base}/ai/ghosts?${statsQuery(route)}`, 300_000);
  useInOrderReady(Boolean(q.data || q.error));
  const box = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  const any = Boolean(q.data && (q.data.rows.length || q.data.caught.length));
  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setSeen(true), { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, [any, seen]);
  if (!q.data || !any) return null;
  const { rows, caught } = q.data;
  const asked = rows.reduce((n, r) => n + r.asked, 0);
  const people = rows.reduce((n, r) => n + r.people, 0);
  return (
    <section
      ref={box}
      className="card rise p-5"
      style={{ '--i': 1 } as CSSProperties}
      data-ghosts
      data-seen={seen || undefined}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div>
          <h3 className="flex items-center gap-1 card-h">
            Pages AI thinks you have
            <InfoTip side="left">
              When someone asks an AI about you, it opens an address it believes in. These answered “not found”: some
              moved, some were never there. The line shows the page each was probably meant to be.
            </InfoTip>
          </h3>
          {rows.length > 0 && (
            <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[16px] text-ink-2">
              <span className="num text-[34px] text-ink">
                <CountUp value={asked} format={compact} />
              </span>
              <span title={people > 0 ? `${compact(people)} people landed there too` : undefined}>
                {asked === 1 ? 'time' : 'times'} AI found nothing
              </span>
            </p>
          )}
        </div>
        {canEdit && rows.length > 0 && <AskAiButton request={jobFor(site.domain, rows)} />}
      </header>
      {rows.length > 0 && (
        <Short rows={rows} first={6}>
          {(shown) => (
            <ul className="mt-4 space-y-2.5">
              {shown.map((r, i) => (
                <li
                  key={r.path}
                  className="ghost"
                  style={{ '--n': i } as CSSProperties}
                  title={`${r.apps.join(', ')} · last ${timeAgo(r.last)}${r.once ? ' · this address used to work' : ''}`}
                >
                  <span className="ghost-gone">
                    <span className="flex shrink-0 -space-x-1">
                      {r.apps.slice(0, 3).map((a) => (
                        <span key={a} className="grid h-[22px] w-[22px] place-items-center rounded-full bg-surface">
                          {hasBrand(a) ? <BrandIcon name={a} size={14} /> : <Icon name="ai" size={14} />}
                        </span>
                      ))}
                    </span>
                    <span className="min-w-0 truncate">{r.path}</span>
                  </span>
                  <span className={`ghost-line ${r.to?.how === 'page' ? '' : 'ghost-open'}`} aria-hidden />
                  {r.to?.how === 'page' ? (
                    <span className="ghost-real">
                      <span className="min-w-0 truncate">{r.to.path}</span>
                    </span>
                  ) : (
                    <span
                      className="ghost-none"
                      title={r.to ? `Nothing like it in ${r.to.path}` : 'Nothing like it here yet'}
                    >
                      no page
                    </span>
                  )}
                  <span className="ghost-times tnum">{compact(r.asked)}×</span>
                </li>
              ))}
            </ul>
          )}
        </Short>
      )}
      {caught.length > 0 && (
        <p className={rows.length ? 'mt-4' : 'mt-2'}>
          <Status tone="good">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {caught.length === 1 ? (
                <>
                  <span className="font-mono">{caught[0]!.path}</span> works now, opened{' '}
                  {caught[0]!.since === 1 ? 'once' : `${compact(caught[0]!.since)} times`} since
                </>
              ) : (
                `${caught.length} work now, opened ${compact(caught.reduce((n, c) => n + c.since, 0))} times since`
              )}
            </span>
          </Status>
        </p>
      )}
    </section>
  );
}
