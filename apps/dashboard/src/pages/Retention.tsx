import type { CSSProperties } from 'react';
import { useApp } from '../context';
import { useData } from '../api';
import { compact } from '../format';
import { usePhone } from '../media';
import { navigate, setParam } from '../router';
import { snippetFor } from './AddSite';
import { AskAiButton } from '../components/setup';
import { Button, Card, Empty, ErrorNote, Spinner, Stat, Stats, Tabs } from '../components/ui';

interface Retention {
  weeks: number;
  /** Each group's last number is this week, still going. */
  cohorts: Array<{ cohort: string; size: number; weeks: number[]; counts: number[] }>;
  /** By week, over the groups for which that week is over; null when it is over for none. */
  average: Array<number | null>;
  available: boolean;
  note: string | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const weekLabel = (d: string) => {
  const [, m, day] = d.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${day}`;
};

export default function RetentionPage() {
  const { base, route, site } = useApp();
  const weeks = route.params.weeks ?? '8';
  const phone = usePhone();
  const r = useData<Retention>(`${base}/retention?weeks=${weeks}`);
  const d = r.data;

  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!d)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );

  if (!d.available)
    return (
      <div className="card">
        <Empty
          icon="retention"
          title="See who comes back"
          action={
            <div className="flex flex-col items-center gap-1">
              <AskAiButton
                request={`On my website ${site.domain}, make RankTape recognise people who come back. If the site has logins, call this right after someone signs in, with our own user id (never an email): ranktape.identify('user_123'). If it has no logins, replace the RankTape script tag with this one, and remind me to mention the cookie it sets in my privacy notice: ${snippetFor(site.domain, true)}`}
              />
              <Button variant="ghost" onClick={() => navigate({ view: 'settings', params: { tab: 'install' } })}>
                Install settings
              </Button>
            </div>
          }
        >
          A returning visitor looks new the next day until this is on.
        </Empty>
      </div>
    );

  const maxWeek = Math.max(1, ...d.cohorts.map((c) => c.weeks.length - 1));
  const cols = Array.from({ length: maxWeek }, (_, i) => i + 1);
  // Shade relative to the best return rate (week 0 is always 100%, so it is shown as a count instead).
  const top = Math.max(1, ...d.cohorts.flatMap((c) => c.weeks.slice(1, -1)));
  const shade = (v: number) => {
    if (!v) return { background: 'transparent', color: 'var(--muted)' };
    const step = Math.min(7, Math.max(1, Math.ceil((v / top) * 7)));
    return { background: `var(--q${step})`, color: `var(--qi${step})` };
  };
  const w1 = d.average[1] ?? null;
  const w4 = d.average[4] ?? null;
  const best = d.cohorts.filter((c) => c.weeks.length > 2 && c.size >= 5).sort((a, b) => b.weeks[1]! - a.weeks[1]!)[0];
  const total = d.cohorts.reduce((a, c) => a + c.size, 0);

  return (
    <div className="space-y-4">
      <Stats>
        <Stat label="People" value={compact(total)} hint={`First seen in the last ${d.weeks} weeks`} />
        <Stat label="Back after a week" value={w1 === null ? '–' : `${w1}%`} />
        <Stat label="After a month" value={w4 === null ? '–' : `${w4}%`} />
        <Stat
          label="Best week"
          value={best ? `${best.weeks[1]}%` : '–'}
          hint={
            best
              ? `Of the people who first came the week of ${weekLabel(best.cohort)}`
              : 'Of the weeks with 5 people or more'
          }
        />
      </Stats>

      <Card
        title="Who comes back"
        subtitle="Each row is a group of people who first visited that week. The stronger the shade, the more of them came back. It counts people RankTape can recognise across days: logged-in users, and everyone when attribution is on."
        right={
          <Tabs
            value={weeks}
            onChange={(v) => setParam('weeks', v === '8' ? null : v)}
            options={(phone ? (['4', '8'] as const) : (['4', '8', '12', '16'] as const)).map((n) => [
              n,
              phone ? `${n}w` : `${n} weeks`,
            ])}
          />
        }
        className={r.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}
      >
        <div
          className="weeks"
          style={{ '--weeks': cols.length } as CSSProperties}
          role="table"
          aria-label="Who comes back"
        >
          <div className="weeks-row weeks-head" role="row">
            <span role="columnheader">First came</span>
            <span role="columnheader" className="weeks-people">
              People
            </span>
            {cols.map((n) => (
              <span key={n} role="columnheader" title={`${n} ${n === 1 ? 'week' : 'weeks'} later`}>
                {phone ? n : `+${n}w`}
              </span>
            ))}
          </div>
          {d.cohorts.map((c) => (
            <div key={c.cohort} className="weeks-row" role="row">
              <span role="rowheader" title={`${compact(c.size)} people`}>
                {weekLabel(c.cohort)}
              </span>
              <span role="cell" className="weeks-people tnum">
                {compact(c.size)}
              </span>
              {cols.map((n) => {
                const v = c.weeks[n];
                if (v === undefined) return <span key={n} role="cell" />;
                const going = n === c.weeks.length - 1;
                return (
                  <span
                    key={n}
                    role="cell"
                    className="weeks-cell tnum"
                    style={going ? { boxShadow: 'inset 0 0 0 1px var(--axis)', color: 'var(--ink-2)' } : shade(v)}
                    title={`${compact(c.counts[n] ?? 0)} of ${compact(c.size)} people who first came the week of ${weekLabel(c.cohort)} came back in week ${n} (${v}%)${going ? ' so far: that week is this week' : ''}`}
                  >
                    {v ? (phone ? Math.round(v) || '<1' : `${v}%`) : '·'}
                  </span>
                );
              })}
            </div>
          ))}
          <div className="weeks-row weeks-all" role="row">
            <span role="rowheader">All</span>
            <span role="cell" className="weeks-people" />
            {cols.map((n) => {
              const v = d.average[n] ?? null;
              return (
                <span key={n} role="cell" className="tnum">
                  {v === null ? '' : phone ? Math.round(v) : `${v}%`}
                </span>
              );
            })}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[15px] text-muted">
          <span className="inline-flex items-center gap-2">
            0%
            <span className="flex h-2 w-28 overflow-hidden rounded-full sm:w-40">
              {[1, 2, 3, 4, 5, 6, 7].map((s) => (
                <span key={s} className="flex-1" style={{ background: `var(--q${s})` }} />
              ))}
            </span>
            {top}%
          </span>
          <span className="inline-flex items-center gap-2">
            <span
              className="h-3.5 w-5 rounded-[4px]"
              style={{ boxShadow: 'inset 0 0 0 1px var(--axis)' }}
              aria-hidden
            />
            still going
          </span>
        </div>
      </Card>
    </div>
  );
}
