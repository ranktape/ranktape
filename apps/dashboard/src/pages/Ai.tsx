import { useState, type CSSProperties } from 'react';
import { useData, type Timeseries } from '../api';
import { useLiveEvent } from '../live';
import { useApp } from '../context';
import { agoShort, compact, countryName, countWhenFew, money, timeAgo } from '../format';
import { InOrder } from '../inOrder';
import { usePhone } from '../media';
import { navigate, statsQuery } from '../router';
import { Gains } from '../components/Gains';
import { Icon } from '../components/icons';
import { Change, CountUp, RowBar } from '../components/kit';
import { AppLogo, BrandIcon, Flag, hasBrand, knownDomainFor, LogoTile, SiteIcon } from '../components/logos';
import { InfoTip, LiveDot, Short } from '../components/ui';
import { NoVisits } from '../components/nothing';
import { HiddenAi, useHidden } from '../components/HiddenAi';
import { Panes } from '../components/Panes';
import { PlatformsCard } from '../components/standing';

interface Visit {
  at: number;
  engine: string;
  landing: string;
  country: string;
  device: string;
  pages: number;
  seconds: number;
  revenue: number;
  referrer: string;
}
interface Report {
  period?: { from: number; to: number };
  visitors: number;
  revenue: number;
  converted: number;
  everyone?: number;
  share: number;
  timesBetter: number | null;
  engines: Array<{ name: string; visitors: number; revenue: number; customers: number; first: number; isNew: boolean }>;
  pages: Array<{ path: string; visitors: number; revenue: number }>;
  first_visit_at?: number | null;
  recent: Visit[];
  capture?: { edgeAt?: number; checkAt?: number; checkOk?: boolean };
  answerReads: number;
  answerReadsBefore: number | null;
  answerApps: Array<{ app: string; org: string; reads: number; pages: number; last: number }>;
  answerRecent: AnswerRead[];
}
interface AnswerRead {
  at: number;
  app: string;
  org: string;
  bot: string;
  path: string;
}
type Moment = ({ kind: 'visit' } & Visit) | ({ kind: 'read' } & AnswerRead);
interface FeedItem {
  id: string;
  at: number;
  kind: string;
  source: string;
  channel?: string;
  path: string;
  country: string;
  amount?: number;
  label: string;
}

function EngineLogo({ name, size = 18 }: { name: string; size?: number }) {
  if (hasBrand(name)) return <BrandIcon name={name} size={size} />;
  const site = knownDomainFor(name);
  return site ? <SiteIcon domain={site} size={size} /> : <Icon name="ai" size={size} />;
}

const HEARS_MS = 14 * 86_400_000;

export default function Ai() {
  const { base, site, route } = useApp();
  const qs = statsQuery(route);
  const report = useData<Report>(`${base}/ai?${qs}`);
  const r = report.data;
  const phone = usePhone();
  const days = useData<Timeseries>(
    `${base}/timeseries?${statsQuery({ ...route, filters: { ...route.filters, channel: 'ai_search' } })}&compare=1&spikes=1`,
  );
  const found = useHidden().hidden?.state === 'found';
  const [live, setLive] = useState<Moment[]>([]);
  const [flash, setFlash] = useState(0);

  useLiveEvent<{ at: number; bot: string; org: string; app?: string; path: string }>(base, 'ai-read', (e) => {
    setFlash((n) => n + 1);
    setLive((l) =>
      [
        { kind: 'read' as const, at: e.at, app: e.app ?? e.org, org: e.org, bot: e.bot, path: e.path || '/' },
        ...l,
      ].slice(0, 20),
    );
  });

  useLiveEvent<FeedItem[]>(base, 'feed', (items) => {
    const fresh = items.filter((i) => i.channel === 'ai_search' && i.kind === 'arrive');
    if (!fresh.length) return;
    setFlash((n) => n + 1);
    setLive((l) =>
      [
        ...fresh.map(
          (f): Moment => ({
            kind: 'visit',
            at: f.at,
            engine: f.source,
            landing: f.path,
            country: f.country,
            device: '',
            pages: 1,
            seconds: 0,
            revenue: 0,
            referrer: '',
          }),
        ),
        ...l,
      ].slice(0, 20),
    );
  });

  if (!r) {
    return (
      <div className="space-y-4" aria-busy="true">
        <PlatformsCard i={0} earned />
        <div className="grid grid-cols-1 gap-4 max-lg:hidden lg:grid-cols-[1.25fr_1fr]">
          <section className="card min-h-[330px]" />
          <section className="card min-h-[330px]" />
        </div>
      </div>
    );
  }

  const seen = new Set<string>();
  const all = [
    ...live,
    ...r.recent.map((v): Moment => ({ kind: 'visit', ...v })),
    ...(r.answerRecent ?? []).map((a): Moment => ({ kind: 'read', ...a })),
  ]
    .sort((a, b) => b.at - a.at)
    .filter((m) => {
      const key = `${m.kind}:${m.at}:${m.kind === 'read' ? m.path : m.landing}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const fresh = new Set(live.map((m) => `${m.kind}:${m.at}`));
  const stream = all.slice(0, 14);
  const newestRead = all.find((m): m is { kind: 'read' } & AnswerRead => m.kind === 'read');
  const known = new Set((r.answerRecent ?? []).map((a) => `${a.at}:${a.path}`));
  const running = !r.period || Date.now() - r.period.to < 3 * 60_000;
  const inPeriod = (at: number) => !r.period || (at >= r.period.from && (running || at < r.period.to));
  const liveReads = live.filter((m) => m.kind === 'read' && inPeriod(m.at) && !known.has(`${m.at}:${m.path}`)).length;
  const reads = (r.answerReads ?? 0) + liveReads;
  const hears = Boolean(r.capture?.edgeAt && Date.now() - r.capture.edgeAt < HEARS_MS) || reads > 0;

  const readers = (r.answerApps ?? [])
    .filter((a) => a.reads > 0)
    .sort((a, b) => b.reads - a.reads)
    .slice(0, 5);
  const top = r.engines[0]?.name ?? '';
  const few = countWhenFew(r.visitors, r.everyone, r.everyone);
  const maxPage = Math.max(...r.pages.map((p) => p.visitors), 1);

  const people = (
    <section className="card rise flex min-w-0 flex-col p-4 sm:p-5" style={{ '--i': 1 } as CSSProperties}>
      <header className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-[19px] font-semibold tracking-[-0.015em]">People from AI</h2>
        {r.visitors > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[16px]">
            <span>
              <b className="tnum font-semibold">{few ?? `${r.share}%`}</b>{' '}
              <span className="text-muted">{few ? '' : 'of all'}</span>
            </span>
            {r.timesBetter && (
              <span>
                <b className="tnum font-semibold">{r.timesBetter}×</b>{' '}
                <span className="text-muted">likelier to buy</span>
              </span>
            )}
          </div>
        )}
      </header>
      <div className="mt-auto pt-4">
        {r.visitors > 0 ? (
          days.data ? (
            <Gains
              data={days.data}
              what="visitors"
              name="People AI sent each day"
              height={phone ? 230 : 236}
              first={r.first_visit_at}
            />
          ) : (
            <div className={phone ? 'h-[230px]' : 'h-[236px]'} aria-busy="true" />
          )
        ) : r.first_visit_at === null ? (
          <NoVisits icon="ai" title="Nobody from an AI chat yet" />
        ) : (
          <p className="py-10 text-center text-[16px] text-muted">Nobody in these dates.</p>
        )}
      </div>
    </section>
  );

  const asked = (
    <section className="card rise flex min-w-0 flex-col p-4 sm:p-5" style={{ '--i': 2 } as CSSProperties}>
      <h2 className="flex min-h-8 items-center gap-1 text-[19px] font-semibold tracking-[-0.015em]">
        Asked about you
        <InfoTip side="left">
          Times ChatGPT, Claude or Perplexity opened one of your pages because someone asked them something, right then.
          It happens before anybody clicks.
        </InfoTip>
      </h2>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="num text-[44px] sm:text-[52px]">
          {hears ? <CountUp value={reads} format={compact} /> : <span className="text-faint">–</span>}
        </span>
        {hears && r.answerReadsBefore !== null && <Change cur={reads} prev={r.answerReadsBefore} />}
        {newestRead && (
          <span
            key={newestRead.at}
            className="ml-auto flex items-center gap-1.5 text-[15px] text-muted"
            title={`${newestRead.app} opened ${newestRead.path} for someone asking it something, ${timeAgo(newestRead.at)}`}
          >
            {fresh.has(`read:${newestRead.at}`) && <LiveDot />}
            <AppLogo app={newestRead.app} org={newestRead.org} size={15} />
            <span className="tnum">{agoShort(newestRead.at)}</span>
          </span>
        )}
      </div>
      {!newestRead && reads === 0 && !hears && (
        <button
          type="button"
          onClick={() => navigate({ view: 'crawls' })}
          className="press group mt-2 inline-flex items-center gap-1.5 text-left text-[16px] font-medium"
        >
          See ChatGPT and Claude open your pages
          <Icon
            name="arrowRight"
            size={15}
            className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
          />
        </button>
      )}
      {readers.length > 0 && (
        <ul className="-mx-2 mt-auto pt-4">
          {readers.map((a, i) => (
            <li key={a.app} style={{ '--i': i } as CSSProperties}>
              <button
                type="button"
                onClick={() => navigate({ view: 'crawls' })}
                title={`See what ${a.app} read`}
                className="press flex h-12 w-full items-center gap-3 rounded-[12px] px-2 text-left hover:bg-hover"
              >
                <LogoTile size={30} className="rounded-[10px]">
                  <AppLogo app={a.app} org={a.org} size={16} />
                </LogoTile>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16px] font-medium leading-tight">{a.app}</span>
                  <RowBar under w={(a.reads / readers[0]!.reads) * 100} hue="var(--c-ai)" />
                </span>
                <span className="tnum w-[52px] shrink-0 text-right text-[16px] font-semibold">{compact(a.reads)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const feed = stream.length > 0 && (
    <section className="card rise min-w-0 p-3" style={{ '--i': 2 } as CSSProperties}>
      <h3 className="mb-1 flex items-center gap-2 px-1 card-h">
        <span key={flash}>
          <LiveDot />
        </span>
        As it happens
      </h3>
      <Short rows={stream} first={6}>
        {(rows) => (
          <ul>
            {rows.map((v, i) => {
              const read = v.kind === 'read';
              const path = read ? v.path : v.landing;
              return (
                <li
                  key={`${v.kind}:${v.at}:${i}`}
                  className={`flex h-[46px] items-center gap-3 px-1 ${fresh.has(`${v.kind}:${v.at}`) ? 'feed-in' : ''}`}
                  title={
                    read
                      ? `${v.app} opened ${path} for someone asking it something`
                      : `Someone came from ${v.engine} to ${path}${v.pages > 1 ? ` and read ${v.pages} pages` : ''}`
                  }
                >
                  <LogoTile size={30} className="rounded-[10px]">
                    {read ? <AppLogo app={v.app} org={v.org} size={15} /> : <EngineLogo name={v.engine} size={15} />}
                  </LogoTile>
                  <Icon
                    name={read ? 'eye' : 'visitors'}
                    size={16}
                    className={`shrink-0 ${read ? 'text-faint' : 'text-ink'}`}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{path}</span>
                  {!read && v.revenue > 0 && (
                    <span className="tnum badge badge-money shrink-0">{money(v.revenue, site.currency)}</span>
                  )}
                  {!read && v.country && (
                    <span title={countryName(v.country)}>
                      <Flag code={v.country} size={16} />
                    </span>
                  )}
                  <span className="tnum w-[34px] shrink-0 text-right text-[15px] text-muted">{agoShort(v.at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Short>
    </section>
  );

  const pages = r.pages.length > 0 && (
    <section className="card rise min-w-0 p-3" style={{ '--i': 3 } as CSSProperties}>
      <h3 className="mb-1 px-1 card-h">Pages AI sends people to</h3>
      <ul>
        {r.pages.map((p) => (
          <li key={p.path}>
            <button
              type="button"
              onClick={() => navigate({ view: 'watch', params: { page: p.path } })}
              className="press group flex h-12 w-full items-center gap-3 rounded-[10px] px-1 text-left hover:bg-hover"
              title={'See this page live'}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[15px] leading-tight">{p.path}</span>
                <RowBar under w={(p.visitors / maxPage) * 100} hue="var(--d1)" />
              </span>
              <span className="tnum w-[48px] shrink-0 text-right text-[16px] font-semibold">{compact(p.visitors)}</span>
              {r.revenue > 0 && (
                <span className="tnum w-[52px] shrink-0 text-right text-[15px] text-ink-2">
                  {p.revenue ? money(p.revenue, site.currency, { compact: true }) : '—'}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  const hidden = <HiddenAi top={newestRead?.app ?? top} />;
  if (phone)
    return (
      <Panes
        id="ai"
        panes={[
          {
            key: 'people',
            label: 'People',
            icon: 'visitors',
            body: (
              <>
                <PlatformsCard i={0} earned />
                {people}
              </>
            ),
          },
          {
            key: 'asked',
            label: 'Asked',
            icon: 'ai',
            body: (
              <>
                {asked}
                {feed}
              </>
            ),
          },
          pages && { key: 'pages', label: 'Pages', icon: 'note', body: pages },
          found && { key: 'hidden', label: 'Hidden', icon: 'eyeOff', body: hidden },
        ]}
      />
    );
  return (
    <div className="space-y-4">
      <PlatformsCard i={0} earned />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.25fr_1fr]">
        {people}
        {asked}
      </div>
      <InOrder waitMs={2500} className="relative flex flex-col gap-4">
        {hidden}
        <div className={`grid grid-cols-1 gap-4 ${feed && pages ? 'lg:grid-cols-[1.25fr_1fr]' : ''}`}>
          {feed}
          {pages}
        </div>
      </InOrder>
    </div>
  );
}
