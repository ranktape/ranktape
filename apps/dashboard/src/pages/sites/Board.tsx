import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { monthWord, moved, pressing, type Glance, type Need, type NeedKind } from '@ranktape/shared/src/glance';
import { send, toast, type Site } from '../../api';
import { compact, plural, timeAgo } from '../../format';
import { navigate, type View } from '../../router';
import { Icon } from '../../components/icons';
import { SiteIcon } from '../../components/logos';
import { Spark } from '../../components/spark';
import { Button, Delta, LiveDot, Spinner, useCopy } from '../../components/ui';

/**
 * Many websites on one page, for whoever looks after them: the ones that need somebody come first, each with
 * the one line that says why, and that line opens the place where it is dealt with. The rest are below,
 * busiest first.
 */

const WHERE: Record<NeedKind, { view: View; tab?: string }> = {
  quiet: { view: 'settings', tab: 'install' },
  no_tag: { view: 'settings', tab: 'install' },
  google_stopped: { view: 'grow', tab: 'connect' },
  google_down: { view: 'grow', tab: 'traffic' },
  people_down: { view: 'overview' },
  wrote: { view: 'grow', tab: 'report' },
  said_yes: { view: 'grow', tab: 'report' },
  report_ready: { view: 'grow', tab: 'report' },
};
const FROM_CLIENT: NeedKind[] = ['wrote', 'said_yes', 'report_ready'];
const open = (site: Site, to: { view: View; tab?: string } = { view: 'overview' }, id?: string) =>
  navigate({
    site: site.domain,
    view: to.view,
    params: { ...(to.tab ? { tab: to.tab } : {}), ...(id ? { id } : {}) },
    filters: {},
  });

/** Why a site is up here. Pressing it goes to where it is dealt with. */
export function NeedLine({ site, need, more, reportId }: { site: Site; need: Need; more: number; reportId?: string }) {
  const client = FROM_CLIENT.includes(need.kind);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        open(site, WHERE[need.kind], client ? reportId : undefined);
      }}
      className="press group/need relative z-10 -mx-1.5 inline-flex max-w-full items-baseline gap-2 rounded-lg px-1.5 py-0.5 text-left text-[16px] text-ink-2 hover:bg-hover hover:text-ink"
    >
      <i
        className="block h-2 w-2 shrink-0 -translate-y-px rounded-full"
        style={{ background: client ? 'var(--d1)' : 'var(--down-bad)' }}
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {need.text}
        {more > 0 && <span className="text-muted"> +{more}</span>}
      </span>
    </button>
  );
}

function Num({ label, n, before, money }: { label: string; n: number | null; before?: number; money?: ReactNode }) {
  return (
    <span className="block min-w-0">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="num text-[22px]">{n === null ? <span className="text-faint">–</span> : compact(n)}</span>
        {n !== null && before !== undefined && moved(n, before) && <Delta cur={n} prev={before} />}
        {money}
      </span>
      <span className="mt-0.5 block text-[15px] text-muted lg:hidden">{label}</span>
    </span>
  );
}

function Report({ site, g, busy, onMake }: { site: Site; g: Glance; busy: boolean; onMake?: () => void }) {
  const [copied, copy] = useCopy();
  const r = g.report;
  const go = () => open(site, { view: 'grow', tab: 'report' }, r?.id);
  const said =
    'press relative z-10 -mx-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-left text-[16px] hover:bg-hover';
  const quiet = `${said} text-muted hover:text-ink`;
  if (busy)
    return (
      <span className="inline-flex min-h-9 items-center gap-2 text-[16px] text-muted">
        <Spinner size={14} /> Making
      </span>
    );
  if (!r || (!g.month_made && r.period !== '28d')) {
    if (!onMake)
      return r ? (
        <button type="button" onClick={go} className={quiet}>
          {r.opens ? `Opened ${timeAgo(r.last_open_at)}` : `${monthWord(r.period)}'s`}
        </button>
      ) : (
        <span className="text-[16px] text-faint">–</span>
      );
    return (
      <button type="button" onClick={onMake} className={quiet}>
        <Icon name="plus" size={15} /> Make {monthWord(g.month)}'s
      </button>
    );
  }
  const state = r.yes
    ? { icon: 'check', text: `Yes to ${plural(r.yes, 'step')}`, tone: 'text-[var(--up-good)]' }
    : r.opens
      ? { icon: 'eye', text: `Opened ${timeAgo(r.last_open_at)}`, tone: '' }
      : r.sent_at
        ? { icon: 'mail', text: 'Not opened yet', tone: '' }
        : null;
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      {state ? (
        <button type="button" onClick={go} className={state.tone ? `${said} ${state.tone}` : quiet}>
          <Icon name={state.icon} size={15} /> {state.text}
        </button>
      ) : (
        <button type="button" onClick={go} className={quiet}>
          <Icon name="note" size={15} /> Read and send
        </button>
      )}
      <button
        type="button"
        onClick={() => copy(r.link, r.id)}
        aria-label={`Copy the link of ${site.domain}'s report`}
        title="Copy its link"
        className="press relative z-10 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink"
      >
        <Icon name={copied === r.id ? 'check' : 'copy'} size={15} />
      </button>
    </span>
  );
}

function Row({ site, g, i, busy, onMake }: { site: Site; g?: Glance; i: number; busy: boolean; onMake?: () => void }) {
  const online = site.paused ? 0 : (g?.online ?? site.online ?? 0);
  const need = site.paused ? undefined : g?.needs[0];
  return (
    <li className="board-row rise" style={{ '--i': Math.min(i, 14) } as CSSProperties}>
      <button
        type="button"
        aria-label={`Open ${site.domain}`}
        onClick={() => open(site)}
        className="absolute inset-0 rounded-[14px]"
      />
      <span className="board-name">
        <SiteIcon domain={site.domain} size={26} />
        <span className="min-w-0">
          <span className="flex items-center gap-2.5">
            <span className="truncate text-[17px] font-semibold tracking-[-0.01em]">{site.domain}</span>
            {online > 0 && (
              <span
                className="tnum inline-flex shrink-0 items-center gap-1.5 text-[15px] text-muted"
                title="On the site now"
              >
                <LiveDot /> {compact(online)}
              </span>
            )}
          </span>
          {need && <NeedLine site={site} need={need} more={g!.needs.length - 1} reportId={g!.report?.id} />}
          {site.paused && <span className="block text-[16px] text-muted">Paused, its numbers are kept</span>}
        </span>
      </span>
      <span className="board-spark" aria-hidden>
        <Spark days={g?.days ?? []} height={34} />
      </span>
      <Num label="people" n={g ? g.visitors : null} before={g?.visitors_before} />
      <Num label="from Google" n={g?.google ? g.google.clicks : null} before={g?.google?.before} />
      <span className="board-report">{g && <Report site={site} g={g} busy={busy} onMake={onMake} />}</span>
    </li>
  );
}

export function Board({
  sites,
  byId,
  isDemo,
  reload,
  failed,
}: {
  sites: Site[];
  byId: Map<string, Glance>;
  isDemo: boolean;
  reload: () => void;
  failed: string | null;
}) {
  const [q, setQ] = useState('');
  const [making, setMaking] = useState<{ at: string; done: number; of: number } | null>(null);
  const loaded = byId.size > 0;
  const needs = (s: Site) => (s.paused ? [] : (byId.get(s.id)?.needs ?? []));
  const paused = sites.filter((s) => s.paused).length;
  const { needing, fine } = useMemo(() => {
    const said = q.trim().toLowerCase();
    const list = sites.filter((s) => !said || s.domain.includes(said) || s.name.toLowerCase().includes(said));
    const people = (s: Site) => byId.get(s.id)?.visitors ?? 0;
    const busiest = (a: Site, b: Site) => people(b) - people(a) || a.domain.localeCompare(b.domain);
    return {
      needing: list
        .filter((s) => needs(s).length)
        .sort((a, b) => pressing(needs(a)) - pressing(needs(b)) || busiest(a, b)),
      fine: list
        .filter((s) => !needs(s).length)
        .sort((a, b) => Number(a.paused ?? false) - Number(b.paused ?? false) || busiest(a, b)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites, byId, q]);
  const can = (s: Site) => !isDemo && s.role !== 'viewer';
  // A month with nothing in it makes an empty page, so those are not offered.
  const due = sites.filter((s) => {
    const g = byId.get(s.id);
    return g && can(s) && !g.month_made && (g.google || g.visitors_before + g.visitors > 0);
  });
  const month = due.length ? byId.get(due[0]!.id)!.month : null;
  const make = async (list: Site[]) => {
    if (making) return;
    const bad: string[] = [];
    // One after another: each reads a whole month, and the others on the server should not feel it.
    for (const [i, s] of list.entries()) {
      setMaking({ at: s.id, done: i, of: list.length });
      await send('POST', `/api/sites/${s.id}/client-reports`, { period: byId.get(s.id)!.month }).catch((e) =>
        bad.push(`${s.domain}: ${(e as Error).message}`),
      );
    }
    setMaking(null);
    if (bad.length) toast(bad.length === 1 ? bad[0]! : `${bad.length} could not be made. ${bad[0]}`, 'bad');
    else
      toast(
        list.length === 1
          ? 'Made. Read it, add a line, send the link.'
          : `${list.length} reports made. Read them, add a line, send the links.`,
      );
    reload();
  };
  const waiting = sites.filter((s) => needs(s).length).length;
  const rows = (list: Site[], from: number) =>
    list.map((s, i) => (
      <Row
        key={s.id}
        site={s}
        g={byId.get(s.id)}
        i={from + i}
        busy={making?.at === s.id}
        onMake={due.includes(s) && !making ? () => void make([s]) : undefined}
      />
    ));
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pt-2 sm:mb-8 sm:pt-6">
        <h1 className="text-[30px] font-semibold leading-tight tracking-tight sm:text-[38px]">
          {failed && !loaded
            ? 'Your websites'
            : !loaded
              ? `${sites.length} websites`
              : waiting
                ? `${waiting} of ${sites.length} ${waiting === 1 ? 'needs' : 'need'} you`
                : paused
                  ? `${sites.length - paused} on, ${paused} paused`
                  : `All ${sites.length} are fine`}
        </h1>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {sites.length > 8 && (
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              type="search"
              aria-label="Find a website"
              placeholder="Find"
              className="rt-field h-11 min-w-0 flex-1 bg-surface px-4 text-[16px] sm:w-[150px] sm:flex-none"
            />
          )}
          {month && (due.length > 1 || making) && (
            <Button
              variant="secondary"
              disabled={Boolean(making)}
              onClick={() => void make(due)}
              className="order-last bg-surface max-sm:w-full sm:order-none"
            >
              {making ? (
                <>
                  <Spinner size={14} /> {making.done + 1} of {making.of}
                </>
              ) : (
                `Make ${monthWord(month)}'s ${due.length} reports`
              )}
            </Button>
          )}
          {!isDemo && (
            <Button
              variant="primary"
              icon="plus"
              onClick={() => navigate({ params: { add: 'site' } })}
              aria-label="Add a website"
            >
              Add<span className="hidden sm:inline">a website</span>
            </Button>
          )}
        </div>
      </div>
      <div className="board">
        <div className="board-head" aria-hidden>
          <span />
          <span>30 days</span>
          <span>People</span>
          <span>From Google</span>
          <span>{sites.every((s) => false) ? '' : 'Client report'}</span>
        </div>
        {needing.length > 0 && <ul className="card board-list">{rows(needing, 0)}</ul>}
        {fine.length > 0 && (
          <ul className={`card board-list ${needing.length ? 'mt-4' : ''}`}>{rows(fine, needing.length)}</ul>
        )}
        {!needing.length && !fine.length && (
          <p className="py-10 text-center text-[17px] text-muted">No website with that name.</p>
        )}
      </div>
    </>
  );
}
