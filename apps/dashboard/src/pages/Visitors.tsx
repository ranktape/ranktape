import { useEffect, useState } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { agoShort, compact, countryName, duration, money, titleCase } from '../format';
import { usePhone } from '../media';
import { setParam, statsQuery } from '../router';
import { openVisit } from '../components/open';
import { NoVisits } from '../components/nothing';
import { storyOf, type Visit } from '../components/visit';
import { Card, Seg, Spinner } from '../components/ui';
import { VisitorBadge } from '../components/logos';
import { LOOKS, pickLook, useLook } from '../components/looks';
import { Icon } from '../components/icons';
import {
  VerdictChip,
  VerdictMark,
  lookingTime,
  matters,
  openLonger,
  verdictWord,
  type Verdict,
} from '../components/verdict';

/**
 * Every visit, one line each: who and where, the page they came to, how long they looked, and what came of
 * it. The visits that matter (bought, nearly bought, got stuck) say so in a word; the rest are one quiet
 * picture, so the eye lands on the right ones. Press a line for the whole story.
 */
export default function Visitors() {
  const { base, route, site, pro } = useApp();
  const look = useLook();
  // Half as many on a phone, then the next page: a list nobody gets to the end of isn't read.
  const page = usePhone() ? 25 : 50;
  const [offset, setOffset] = useState(0);
  const only = route.params.verdict as Verdict | undefined;
  useEffect(() => setOffset(0), [look.id, route.period, route.filters, only, page]);
  const q = statsQuery(route, {
    sort: look.sort,
    limit: String(page),
    offset: String(offset),
    ...(look.has ? { has: look.has } : {}),
    ...(only ? { verdict: only } : {}),
  });
  const list = useData<{ total: number; sessions: Visit[] }>(`${base}/sessions?${q}`);
  const rows = list.data?.sessions ?? [];

  return (
    <div className="space-y-4">
      {only && (
        <button
          type="button"
          onClick={() => setParam('verdict', null)}
          className="press inline-flex items-center gap-1 rounded-full bg-surface py-1 pl-1 pr-3 shadow-[var(--card-shadow)]"
          aria-label="Show every visit"
        >
          <VerdictChip s={{ verdict: only, duration_s: 0, pages: 0 }} />
          <Icon name="x" size={14} className="text-muted" />
        </button>
      )}
      <Card pad={false} className={`${list.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}`}>
        <div className="flex items-center justify-between gap-4 px-3.5 pb-1 pt-3.5 max-lg:hidden">
          <Seg className={`seg-card ${pro ? '' : 'seg-pictures'}`} role="tablist" aria-label="Which visits">
            {LOOKS.map((l) => (
              <button
                key={l.id}
                type="button"
                role="tab"
                aria-selected={l.id === look.id}
                aria-label={l.label}
                data-name={pro || l.id === look.id ? undefined : l.label}
                onClick={() => pickLook(l.id)}
              >
                {pro ? l.label : <Icon name={l.icon} size={18} />}
                {!pro && l.id === look.id && <span>{l.label}</span>}
              </button>
            ))}
          </Seg>
          {list.data && (
            <span
              className="tnum flex items-center gap-2 pr-2 text-[17px] font-semibold"
              title={`${list.data.total.toLocaleString('en-US')} ${list.data.total === 1 ? 'visit' : 'visits'}`}
            >
              <Icon name="visitors" size={18} className="text-muted" />
              {compact(list.data.total)} <span className="sr-only">{list.data.total === 1 ? 'visit' : 'visits'}</span>
            </span>
          )}
        </div>
        {list.data && !rows.length ? (
          <NoVisits icon="visitors" title="Nobody here yet">
            Try more days, or another choice.
          </NoVisits>
        ) : (
          <>
            {pro && rows.length > 0 && (
              <div className="visit visit-head" aria-hidden>
                <span />
                <span>Who</span>
                <span>First page</span>
                <span className="text-right">Looked</span>
                <span className="pl-2">Did</span>
                <span className="text-right">Ago</span>
              </div>
            )}
            <ul className="p-2 pt-0 max-lg:pt-2">
              {rows.map((s) => (
                <li key={s.session_id}>
                  <VisitRow s={s} currency={site.currency} />
                </li>
              ))}
            </ul>
            {!list.data && (
              <div className="grid h-32 place-items-center text-ink-2">
                <Spinner />
              </div>
            )}
          </>
        )}
        {list.data && list.data.total > page && (
          <div className="flex items-center justify-between px-4 pb-3 pt-1 text-[15px] text-muted">
            <span className="tnum">
              {compact(offset + 1)}–{compact(Math.min(offset + page, list.data.total))}{' '}
              <span className="text-faint">/ {compact(list.data.total)}</span>
            </span>
            <span className="flex gap-1">
              <button
                type="button"
                className="page-key press"
                aria-label="Previous"
                disabled={!offset}
                onClick={() => setOffset(Math.max(0, offset - page))}
              >
                <Icon name="chevronLeft" size={18} />
              </button>
              <button
                type="button"
                className="page-key press"
                aria-label="Next"
                disabled={offset + page >= list.data.total}
                onClick={() => setOffset(offset + page)}
              >
                <Icon name="chevronRight" size={18} />
              </button>
            </span>
          </div>
        )}
      </Card>
    </div>
  );
}

function VisitRow({ s, currency }: { s: Visit; currency: string }) {
  const phone = usePhone();
  const place = s.city || countryName(s.country);
  return (
    <button type="button" onClick={() => openVisit(s)} className="visit press" title={storyOf(s, currency)}>
      <VisitorBadge source={s.source} country={s.country} size={36} paid={s.revenue > 0} />
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[16px] font-medium">{titleCase(s.name)}</span>
          {s.user_id && (
            <span className="shrink-0 text-muted" title="Signed in">
              <Icon name="key" size={14} />
            </span>
          )}
          <span className="truncate text-[15px] text-muted max-lg:hidden">{place}</span>
        </span>
        {phone && matters(s) && (
          <span
            className={`block truncate text-[15px] leading-tight ${s.verdict === 'stuck' ? 'text-[var(--critical)]' : 'text-muted'}`}
          >
            {verdictWord(s)}
          </span>
        )}
      </span>
      <span className="truncate font-mono text-[15px] text-ink-2 max-sm:hidden">{s.entry_path || s.exit_path}</span>
      <span
        className="tnum text-right text-[15px] text-ink-2 max-lg:hidden"
        title={openLonger(s) ? `Open for ${duration(s.duration_s)}` : undefined}
      >
        {lookingTime(s)}
      </span>
      <span className="flex min-w-0 items-center max-lg:justify-end lg:pl-2">
        {s.revenue > 0 ? (
          <span className="badge badge-money tnum">{money(s.revenue, currency)}</span>
        ) : (
          <VerdictMark s={s} bare={phone} />
        )}
      </span>
      <span className="tnum text-right text-[15px] text-muted">{agoShort(s.started)}</span>
    </button>
  );
}
