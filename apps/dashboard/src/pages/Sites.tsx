import { useEffect, useMemo, type CSSProperties } from 'react';
import type { Glance } from '@ranktape/shared/src/glance';
import { useData, type Me, type Site } from '../api';
import { AccountMenu } from '../components/account';
import { DEMO_EMAIL } from '../context';
import { compact, money, timeAgo } from '../format';
import { navigate, type View } from '../router';
import { tabPlace } from '../tab';
import { Logo } from '../components/brand';
import { Icon } from '../components/icons';
import { SiteIcon } from '../components/logos';
import { LiveDot } from '../components/ui';
import { CountUp } from '../components/kit';
import { Spark } from '../components/spark';
import { Board, NeedLine } from './sites/Board';

/** From this many on, a list that says who needs somebody beats a wall of cards. */
const MANY = 4;

/**
 * All your websites at once: each one is a card with its last 30 days as a line, how many people came, and
 * who is on it right now. Press one to open it. Busiest first. With many of them it is a list instead, the
 * ones that need somebody on top (sites/Board.tsx).
 */
export default function Sites({ me, sites }: { me: Me | null; sites: Site[] }) {
  const glance = useData<Glance[]>('/api/sites/glance', 60_000);
  const byId = useMemo(() => new Map((glance.data ?? []).map((g) => [g.id, g])), [glance.data]);
  const sorted = useMemo(
    () =>
      [...sites].sort(
        (a, b) => (byId.get(b.id)?.visitors ?? 0) - (byId.get(a.id)?.visitors ?? 0) || a.domain.localeCompare(b.domain),
      ),
    [sites, byId],
  );
  const isDemo = me?.user?.email === DEMO_EMAIL;
  const first = sites[0];
  const go = (view: View, params: Record<string, string>) =>
    first && navigate({ site: first.domain, view, params, filters: {} });

  useEffect(() => {
    tabPlace('All websites · RankTape');
  }, []);

  return (
    <div className="min-h-screen">
      <header className="topbar sticky top-0 z-30">
        <div className="mx-auto flex h-[72px] max-w-[1180px] items-center justify-between px-4 sm:px-6">
          <div className="island -ml-1 flex items-center">
            <Logo size={27} wakes />
          </div>
          {me?.user && (
            <div className="island tail">
              <AccountMenu
                me={me}
                groups={[
                  [
                    { label: 'Team', icon: 'team', run: () => go('settings', { tab: 'team' }) },
                    { label: 'Account', icon: 'user', run: () => go('settings', { tab: 'account' }) },
                  ],
                ]}
              />
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-[1180px] px-4 pb-24 pt-4 sm:px-6">
        {sites.length >= MANY ? (
          <Board sites={sites} byId={byId} isDemo={isDemo} reload={glance.reload} failed={glance.error} />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {sorted.map((s, i) => (
              <SiteCard key={s.id} site={s} g={byId.get(s.id)} i={i} />
            ))}
            {!isDemo && (
              <button
                type="button"
                onClick={() => navigate({ params: { add: 'site' } })}
                className="rise press group grid min-h-[248px] place-items-center rounded-[16px] bg-hover text-muted transition-colors hover:text-ink"
                style={{ '--i': sorted.length } as CSSProperties}
              >
                <span className="flex flex-col items-center gap-3">
                  <span className="grid h-14 w-14 place-items-center rounded-full bg-surface transition-transform group-hover:scale-105">
                    <Icon name="plus" size={24} />
                  </span>
                  <span className="text-[16px] font-medium">Add a website</span>
                </span>
              </button>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function SiteCard({ site, g, i }: { site: Site; g?: Glance; i: number }) {
  const online = site.paused ? 0 : (g?.online ?? site.online ?? 0);
  const need = site.paused ? undefined : g?.needs[0];
  return (
    <div
      className="card tile rise press group relative flex min-h-[248px] flex-col p-5 text-left"
      style={{ '--i': i } as CSSProperties}
    >
      <button
        type="button"
        aria-label={`Open ${site.domain}`}
        onClick={() => navigate({ site: site.domain, view: 'overview', params: {}, filters: {} })}
        className="absolute inset-0 rounded-[16px]"
      />
      <div className="flex items-center gap-3">
        <span className="keycap h-11 w-11 rounded-[12px]">
          <SiteIcon domain={site.domain} size={24} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.01em]">{site.domain}</span>
        {online > 0 && (
          <span
            className="tnum inline-flex shrink-0 items-center gap-1.5 text-[15px] font-semibold"
            title="On the site now"
          >
            <LiveDot /> {compact(online)}
          </span>
        )}
      </div>
      {need && (
        <div className="mt-2">
          <NeedLine site={site} need={need} more={g!.needs.length - 1} reportId={g!.report?.id} />
        </div>
      )}
      {g && !need && online === 0 && (
        <div className="tnum mt-2 truncate text-[15px] text-muted">
          {site.paused
            ? 'Paused, its numbers are kept'
            : g.last_visit_at
              ? `Last visit ${timeAgo(g.last_visit_at)}`
              : 'No visits in 30 days'}
        </div>
      )}
      <div className="mt-auto pt-5">
        <Spark days={g?.days ?? []} />
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <div className="num text-[34px]">
            {g ? <CountUp value={g.visitors} format={(v) => compact(v)} /> : <span className="text-faint">—</span>}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[15px] text-muted">
            <Icon name="visitors" size={15} /> 30 days
          </div>
        </div>
        {g && g.revenue > 0 && (
          <div className="num pb-1 text-[22px]">{money(g.revenue, site.currency, { compact: true })}</div>
        )}
        <Icon
          name="arrowRight"
          size={18}
          className="mb-1.5 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
        />
      </div>
    </div>
  );
}
