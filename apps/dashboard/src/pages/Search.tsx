import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { attempt, send, toast, useData } from '../api';
import { useApp } from '../context';
import { compact, money, shortDate, timeAgo } from '../format';
import { navigate, setParam, setParams } from '../router';
import { connectMessage } from '../searchConnect';
import {
  Badge,
  Button,
  Card,
  Confirm,
  CopyField,
  Delta,
  Empty,
  ErrorNote,
  InfoTip,
  Select,
  Spinner,
  Stat,
  Stats,
  Status,
  Tabs,
} from '../components/ui';
import { GoogleNote } from '../components/GoogleNote';
import { ToGoogle } from '../components/ToGoogle';
import { Icon } from '../components/icons';
import { Lines } from '../components/Lines';
import { Panes } from '../components/Panes';
import { Sign } from '../components/Sign';
import { PlaceMark } from '../components/standing';
import { WhatIfDial } from '../components/WhatIfDial';
import { WhyClicks } from '../components/WhyClicks';
import { SemrushPages } from '../components/semrush';

interface Q {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  est_revenue: number;
  clicks_prev: number;
  top_page: string;
}
interface Mover {
  query: string;
  clicks: number;
  clicks_prev: number;
  change: number;
  position: number;
}
/** A day Google is still counting: shown, never compared (gsc/fresh.ts on the server). */
interface FreshDay {
  date: string;
  clicks: number;
  impressions: number;
  readAt: number;
  /** where it will probably end, once the site has enough days to learn from */
  likely: { likely: number; low: number; high: number; pairs: number; checked: { inside: number; of: number } } | null;
}
interface AiPage {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  /** the normal search that brings this page the most clicks */
  try_search?: string;
}
interface Insights {
  available: boolean;
  note?: string;
  window?: { from: string; to: string; lastData: string; note: string };
  fresh?: FreshDay[];
  /** days Google changed after calling them final (gsc/fresh.ts revisedDays) */
  revised?: Array<{ date: string; was: number; now: number; at: number }>;
  totals?: {
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
    previous: { clicks: number; impressions: number; ctr: number; position: number };
  };
  /** what Google's AI answers did, part of the totals. null: Google gave nothing */
  ai?: {
    clicks: number;
    impressions: number;
    ctr: number;
    share: number | null;
    previous: { clicks: number; impressions: number } | null;
    pages: AiPage[];
    places?: Array<{ place: 'lens' | 'discover'; clicks: number; impressions: number; ctr: number; pages: AiPage[] }>;
    since: string;
  } | null;
  currency?: string;
  topQueries?: Q[];
  moneyQueries?: Q[];
  strikingDistance?: Array<{
    query: string;
    page: string;
    position: number;
    impressions: number;
    clicks: number;
    extra_clicks_if_top3: number;
    est_extra_revenue: number;
  }>;
  ctrGaps?: Array<{
    query: string;
    page: string;
    position: number;
    impressions: number;
    ctr: number;
    expected_ctr: number;
    missed_clicks: number;
  }>;
  cannibalization?: Array<{
    query: string;
    pages: Array<{ page: string; position: number; impressions: number; clicks: number }>;
  }>;
  rising?: Mover[];
  falling?: Mover[];
  estimates?: string;
}
interface Gsc {
  connected: boolean;
  available: boolean;
  /** connecting means adding this address in Search Console, instead of a Google sign-in */
  service_email?: string | null;
  /** connecting is one sign-in, on the Connect page */
  one_click?: boolean;
  users_page?: string;
  status?: string;
  error?: string | null;
  property?: string | null;
  properties?: string[];
  account?: string | null;
  lastSyncAt?: number | null;
  syncing?: boolean;
  /** RankTape can add the site to Google itself (Get found) */
  can_add?: boolean;
  insights: Insights | null;
}

/** Search Console pages are stored without the protocol ("example.com/blog/x"): show just the path. */
const pathOf = (url: string) => {
  try {
    const u = new URL(/^https?:\/\//.test(url) ? url : `https://${url}`);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

type Tab = 'top' | 'ai' | 'money' | 'striking' | 'ctr' | 'cannibal' | 'movers';
const TAB_HELP: Record<Tab, string> = {
  top: 'What people typed in Google before clicking to your site.',
  ai: 'The pages Google’s AI answers link to. Google doesn’t say for which searches, so try each page’s best one.',
  money: 'Searches whose visitors go on to pay. Estimated from each landing page’s revenue per visit.',
  striking: 'You are on page 1–2 but not top 3. Small improvements here bring the most extra clicks.',
  ctr: 'You rank high but few people click. Rewrite the title and description to win the click.',
  cannibal:
    'Several of your pages compete for the same search, so Google splits your ranking. Merge them or make one the clear answer.',
  movers: 'Searches gaining or losing clicks compared with the previous period.',
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Google's own day as "Sun 21 Dec". */
function dayName(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * Google's newest days, which it keeps adding to for two or three days. The bar fills with what is in so far;
 * once this site has two weeks of first reads and final numbers, a light band shows where the day will
 * probably end and a tick marks the likeliest. They are never in the totals or the comparisons above. Under
 * them, days Google changed after it had called them final: what it said first, and what it says now.
 */
function Newest({ days, revised }: { days: FreshDay[]; revised: NonNullable<Insights['revised']> }) {
  const top = Math.max(1, ...days.map((d) => Math.max(d.clicks, d.likely?.high ?? 0)));
  const at = (n: number) => `${Math.min(100, (n / top) * 100)}%`;
  return (
    <section
      className="card rise p-4 sm:p-5"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="Days Google is still counting"
    >
      <h3 className="mb-3 flex items-center gap-1 text-[17px] font-semibold tracking-[-0.01em]">
        Still counting
        <InfoTip>
          Google adds to its newest days for 2 to 3 days. They aren't in the totals yet: the tick is where each will
          probably end.
          {revised.length > 0 && ' The crossed out numbers are days Google changed after calling them final.'}
        </InfoTip>
      </h3>
      <ul className="space-y-1">
        {days.map((d, i) => {
          const l = d.likely;
          return (
            <li
              key={d.date}
              className="flex h-10 items-center gap-4 text-[16px]"
              title={
                l
                  ? `Probably ends between ${compact(l.low)} and ${compact(l.high)}. Learned from ${l.pairs} of your days${l.checked.of ? `; on your past days this was right ${l.checked.inside} of ${l.checked.of} times` : ''}.`
                  : undefined
              }
            >
              <span className="w-[92px] shrink-0 whitespace-nowrap text-ink-2">{dayName(d.date)}</span>
              <span className="relative h-2 min-w-0 flex-1 rounded-full bg-[var(--s1-bar)]" aria-hidden>
                {l && (
                  <span
                    className="nb-range absolute inset-y-0 rounded-full bg-[var(--d1-soft)]"
                    style={{ left: at(l.low), width: `calc(${at(l.high)} - ${at(l.low)})` }}
                  />
                )}
                <span
                  className="t-grow absolute inset-y-0 left-0 rounded-full bg-[var(--d1)]"
                  style={{ width: at(d.clicks), '--i': i } as CSSProperties}
                />
                {l && (
                  <span
                    className="nb-day absolute -inset-y-1 w-[3px] -translate-x-1/2 rounded-full bg-[var(--d1-strong)]"
                    style={{ left: at(l.likely) }}
                  />
                )}
              </span>
              <span className="tnum w-[84px] shrink-0 text-right">
                <b className="font-semibold">{compact(d.clicks)}</b>
                {l && <span className="text-muted"> → {compact(l.likely)}</span>}
              </span>
            </li>
          );
        })}
        {revised.map((d) => (
          <li
            key={d.date}
            className="flex h-10 items-center justify-between gap-4 text-[16px]"
            title={`Google changed this on ${shortDate(d.at)}`}
          >
            <span className="text-ink-2">{dayName(d.date)}</span>
            <span className="tnum">
              <s className="text-muted">{compact(d.was)}</s> <span aria-hidden>→</span>{' '}
              <b className="font-semibold">{compact(d.now)}</b>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Answers = NonNullable<Insights['ai']>;
const PLACE: Record<'search' | 'lens' | 'discover', string> = {
  search: 'Search',
  lens: 'Photos',
  discover: 'Discover',
};
/** What came of one page, on the dashboard. */
const seePage = (url: string) => navigate({ view: 'overview', filters: { page: pathOf(url) } });

/**
 * The pages Google's AI answers link to. Each opens in one press, and so does the answer itself: Google never
 * says which searches its answers came from, so the search offered is the one that already brings that page
 * the most clicks.
 */
function AiAnswers({ ai }: { ai: Answers }) {
  const [asked, setAsked] = useState<keyof typeof PLACE>('search');
  const all = [{ place: 'search' as const, clicks: ai.clicks, pages: ai.pages }, ...(ai.places ?? [])];
  const now = all.find((p) => p.place === asked) ?? all[0]!;
  const most = Math.max(1, ...now.pages.map((r) => r.clicks));
  return (
    <>
      {all.length > 1 && (
        <div className="pb-2">
          <Tabs
            value={now.place}
            onChange={setAsked}
            options={all.map((p) => [
              p.place,
              <>
                {PLACE[p.place]} <Badge>{compact(p.clicks)}</Badge>
              </>,
            ])}
          />
        </div>
      )}
      <Lines
        rows={now.pages}
        id={(r) => r.page}
        mono
        name={(r) => pathOf(r.page)}
        head="Page"
        bar={(r) => (r.clicks / most) * 100}
        cols={[
          { key: 'n', head: 'Clicks', w: 64, phone: 44, strong: true, get: (r) => compact(r.clicks) },
          { key: 's', head: 'Shown', w: 72, phone: 0, get: (r) => compact(r.impressions) },
          {
            key: 'go',
            w: 40,
            get: (r) =>
              r.try_search ? (
                <a
                  href={`https://www.google.com/search?udm=50&q=${encodeURIComponent(r.try_search)}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="See the answer"
                  title={`Ask Google's AI “${r.try_search}”, this page's best search`}
                  className="press grid h-10 w-10 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
                >
                  <Icon name="external" size={16} />
                </a>
              ) : null,
          },
        ]}
      />
    </>
  );
}

function InsightTabs({ ins, currency }: { ins: Insights; currency: string }) {
  const { route } = useApp();
  const asked = (route.params.tab as Tab) || 'top';
  const tab = asked === 'ai' && !ins.ai ? 'top' : asked;
  const m = (n: number) => money(n, currency, { compact: true });
  const dash = <span className="text-faint">–</span>;
  // The search whose what-if dial is open (Almost top 3).
  const [dial, setDial] = useState<{ query: string; page: string } | null>(null);
  const many = (n: number | undefined) => (n ? <Badge className="tnum ml-1.5">{n}</Badge> : null);
  const tabs: Array<[Tab, ReactNode]> = [
    ['top', 'Top'],
    ...(ins.ai ? ([['ai', 'AI answers']] as Array<[Tab, ReactNode]>) : []),
    ['money', <>Money{many(ins.moneyQueries?.length)}</>],
    ['striking', <>Almost top 3{many(ins.strikingDistance?.length)}</>],
    ['ctr', <>Low clicks{many(ins.ctrGaps?.length)}</>],
    ['cannibal', <>Competing{many(ins.cannibalization?.length)}</>],
    ['movers', 'Moving'],
  ];
  const top = (tab === 'money' ? ins.moneyQueries : ins.topQueries) ?? [];
  const most = Math.max(1, ...top.map((q) => Math.max(q.clicks, q.clicks_prev)));
  const reach = Math.max(1, ...(ins.strikingDistance ?? []).map((r) => r.extra_clicks_if_top3));
  const missed = Math.max(1, ...(ins.ctrGaps ?? []).map((r) => r.missed_clicks));
  const movers = (['rising', 'falling'] as const).map((k) => ({ k, rows: ins[k] ?? [] }));
  const moved = Math.max(1, ...movers.flatMap((x) => x.rows.map((q) => Math.abs(q.change))));
  return (
    <section className="card rise p-3" aria-label="Searches">
      <header className="mb-1 flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <Tabs size="md" value={tab} onChange={(v) => setParam('tab', v === 'top' ? null : v)} options={tabs} />
        </div>
        <InfoTip side="right">{TAB_HELP[tab]}</InfoTip>
      </header>
      {tab === 'top' || tab === 'money' ? (
        <Lines
          key={tab}
          rows={top}
          id={(q) => q.query}
          head="Search"
          name={(q) => q.query}
          note={(q) => q.top_page && <span className="font-mono">{pathOf(q.top_page)}</span>}
          title={(q) =>
            `“${q.query}”${q.top_page ? ` opens ${pathOf(q.top_page)}` : ''}. ${q.ctr}% of the people who see you press.`
          }
          bar={(q) => (q.clicks / most) * 100}
          was={(q) => (q.clicks_prev / most) * 100}
          onOpen={(q) => q.top_page && seePage(q.top_page)}
          cols={[
            { key: 'n', head: 'Clicks', w: 56, phone: 40, strong: true, get: (q) => compact(q.clicks) },
            {
              key: 'd',
              w: 58,
              phone: 56,
              get: (q) => <Sign now={q.clicks} before={q.clicks_prev} sure={false} small />,
            },
            { key: 's', head: 'Shown', w: 66, phone: 0, get: (q) => compact(q.impressions) },
            { key: 'p', head: 'Place', w: 74, phone: 28, get: (q) => <PlaceMark place={q.position} /> },
            {
              key: 'm',
              head: 'Money',
              w: 66,
              phone: 0,
              get: (q) => (q.est_revenue ? m(q.est_revenue) : dash),
              title: () => 'An estimate, from what the visitors of that page pay',
            },
          ]}
        />
      ) : tab === 'ai' && ins.ai ? (
        <AiAnswers ai={ins.ai} />
      ) : tab === 'striking' ? (
        <>
          {dial && (
            <div className="mb-2 rounded-2xl bg-hover p-4">
              <div className="flex items-center justify-between gap-3">
                <b className="min-w-0 truncate text-[16px] font-semibold">{dial.query}</b>
                <button
                  type="button"
                  className="press grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-hover-strong hover:text-ink"
                  aria-label="Close"
                  onClick={() => setDial(null)}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
              <WhatIfDial key={dial.query + dial.page} query={dial.query} page={dial.page} />
            </div>
          )}
          <Lines
            rows={ins.strikingDistance ?? []}
            id={(r) => r.query + r.page}
            head="Search"
            name={(r) => r.query}
            note={(r) => <span className="font-mono">{pathOf(r.page)}</span>}
            title={(r) =>
              `Shown ${compact(r.impressions)} times at place ${r.position}. ${'Press to see what each place would bring.'}`
            }
            bar={(r) => (r.extra_clicks_if_top3 / reach) * 100}
            hue="var(--gained)"
            onOpen={(r) =>
              setDial(dial?.query === r.query && dial.page === r.page ? null : { query: r.query, page: r.page })
            }
            isOpen={(r) => dial?.query === r.query && dial.page === r.page}
            cols={[
              { key: 'p', head: 'Place', w: 74, phone: 28, get: (r) => <PlaceMark place={r.position} /> },
              {
                key: 'x',
                head: 'In the top 3',
                w: 92,
                phone: 56,
                get: (r) => <Sign now={r.extra_clicks_if_top3} before={0} small />,
                title: (r) => `About ${compact(r.extra_clicks_if_top3)} more clicks`,
              },
              { key: 'm', w: 62, phone: 0, get: (r) => (r.est_extra_revenue ? `+${m(r.est_extra_revenue)}` : dash) },
            ]}
          />
        </>
      ) : tab === 'ctr' ? (
        <Lines
          rows={ins.ctrGaps ?? []}
          id={(r) => r.query + r.page}
          head="Search"
          name={(r) => r.query}
          note={(r) => <span className="font-mono">{pathOf(r.page)}</span>}
          title={(r) => `${r.ctr}% press it. At place ${r.position}, ${r.expected_ctr}% usually do.`}
          bar={(r) => (r.missed_clicks / missed) * 100}
          hue="var(--ring-bad)"
          onOpen={(r) => seePage(r.page)}
          empty="Every title does its job."
          cols={[
            { key: 'p', head: 'Place', w: 74, phone: 28, get: (r) => <PlaceMark place={r.position} /> },
            {
              key: 'r',
              head: 'Press it',
              w: 110,
              phone: 0,
              get: (r) => (
                <>
                  {r.ctr}% <span className="ml-1 text-muted">/ {r.expected_ctr}%</span>
                </>
              ),
              title: (r) => `${r.expected_ctr}% is usual at this place`,
            },
            {
              key: 'x',
              head: 'Missed',
              w: 70,
              phone: 52,
              get: (r) => <Sign now={-r.missed_clicks} before={0} as={-r.missed_clicks} small />,
              title: () => 'Clicks missed',
            },
          ]}
        />
      ) : tab === 'cannibal' ? (
        !ins.cannibalization?.length ? (
          <p className="px-4 py-10 text-center text-[16px] text-muted">No pages in each other's way.</p>
        ) : (
          <ul className="space-y-3 px-2 pb-2 pt-1">
            {ins.cannibalization.map((c) => (
              <li key={c.query}>
                <div className="text-[16px] font-medium">{c.query}</div>
                <ul>
                  {c.pages.map((p) => (
                    <li
                      key={p.page}
                      className="flex h-10 items-center justify-between gap-3 text-[15px]"
                      title={`Shown ${compact(p.impressions)} times`}
                    >
                      <button
                        type="button"
                        onClick={() => seePage(p.page)}
                        className="min-w-0 truncate font-mono text-ink-2 hover:text-ink hover:underline"
                      >
                        {pathOf(p.page)}
                      </button>
                      <span className="tnum flex shrink-0 items-center gap-4">
                        <PlaceMark place={p.position} />
                        <b className="w-10 text-right font-semibold">{compact(p.clicks)}</b>
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          {movers.map(({ k, rows }) => (
            <div key={k} className="min-w-0">
              <h4
                className={`px-2.5 pb-1 pt-2 text-[15px] font-medium ${k === 'rising' ? 'text-up-good' : 'text-down-bad'}`}
              >
                {k === 'rising' ? 'Up' : 'Down'}
              </h4>
              <Lines
                rows={rows}
                id={(q) => q.query}
                first={8}
                name={(q) => q.query}
                bar={(q) => (Math.abs(q.change) / moved) * 100}
                hue={k === 'rising' ? 'var(--gained)' : 'var(--ring-bad)'}
                empty="None."
                cols={[
                  { key: 'd', w: 56, get: (q) => <Sign now={q.clicks} before={q.clicks_prev} as={q.change} small /> },
                ]}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Connecting without a Google sign-in: the owner adds our address to their site in Search Console, and we
 * confirm it with Google.
 */
function AddGoogleAddress({
  email,
  usersPage,
  domain,
  onConnected,
}: {
  email: string;
  usersPage: string;
  domain: string;
  onConnected: () => void;
}) {
  const { base } = useApp();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const check = async () => {
    setBusy(true);
    setProblem('');
    const ok = await attempt(async () => {
      const r = await send<{ connected: boolean; message?: string }>('POST', `${base}/gsc/check`);
      if (r.connected) {
        toast('Google Search connected. Importing your last 90 days.');
        onConnected();
      } else setProblem(r.message ?? '');
    });
    if (!ok) setProblem('');
    setBusy(false);
  };
  return (
    <ol className="mx-auto w-full max-w-md list-decimal space-y-3 pl-5 text-left text-sm text-ink-2">
      <li>
        Open{' '}
        <a
          href={usersPage}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-ink underline underline-offset-2"
        >
          Search Console users
        </a>
        , choose {domain} at the top, and press Add user.
      </li>
      <li>
        Enter this address with Restricted permission:
        <div className="mt-1.5">
          <CopyField value={email} />
        </div>
      </li>
      <li>
        <Button size="sm" loading={busy} onClick={check}>
          I've added it
        </Button>
        {problem && <p className="mt-2 text-xs text-muted">{problem}</p>}
      </li>
    </ol>
  );
}

export default function Search() {
  const { me, base, qs, route, site, isAdmin } = useApp();
  const [poll, setPoll] = useState(false);
  const [busy, setBusy] = useState('');
  const [disconnect, setDisconnect] = useState(false);
  const page = route.filters.page && !route.filters.page.includes('*') ? route.filters.page : '';
  const g = useData<Gsc>(
    `${base}/gsc?${qs}${page ? `&page=${encodeURIComponent(page)}` : ''}&limit=25`,
    poll ? 5000 : undefined,
  );
  const d = g.data;
  useEffect(() => setPoll(!!d?.syncing), [d?.syncing]);

  // Result of the Google consent screen.
  const result = route.params.connect;
  useEffect(() => {
    if (!result) return;
    // Why it failed, in plain words ("Google took too long to answer"), when the server knows.
    const m = connectMessage(result, route.params.why);
    if (m) toast(m[0], m[1]);
    setParams({ connect: null, why: null });
  }, [result]);

  if (g.error) return <ErrorNote error={g.error} onRetry={g.reload} />;
  if (!d)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );

  if (!d.connected)
    return (
      <div className="space-y-4">
        <div className="card">
          <Empty
            icon="seo"
            title="See what people search on Google before they buy"
            action={
              !d.available ? (
                <Status tone="neutral">Google Search isn't switched on yet.</Status>
              ) : isAdmin && d.one_click ? (
                <button
                  type="button"
                  onClick={() => navigate({ view: 'grow', params: { tab: 'connect' } })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-s1 px-3.5 text-sm font-medium text-on-s1 hover:opacity-90"
                >
                  Connect Google
                </button>
              ) : isAdmin && d.service_email ? (
                <AddGoogleAddress
                  email={d.service_email}
                  usersPage={d.users_page ?? ''}
                  domain={site.domain}
                  onConnected={g.reload}
                />
              ) : isAdmin ? (
                <ToGoogle
                  checking={me?.features.googleChecking}
                  href={`${base}/gsc/connect`}
                  className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-s1 px-4 text-[16px] font-medium text-on-s1 hover:opacity-90"
                >
                  Connect Google Search Console
                </ToGoogle>
              ) : (
                <Status tone="neutral">Ask a workspace admin to connect Search Console.</Status>
              )
            }
          >
            See which searches bring buyers, and which page is one push from the top 3. Your pages reach Google by
            themselves too: no sitemap to make.
          </Empty>
          {d.available && isAdmin && <GoogleNote className="-mt-4 pb-7 text-center" />}
        </div>
        <SemrushPages />
      </div>
    );

  const ins = d.insights;
  const t = ins?.available ? ins.totals : undefined;
  const pos = t ? Math.round((t.previous.position - t.position) * 10) / 10 : 0;
  const stale = d.status !== 'error' && !d.syncing && d.lastSyncAt && Date.now() - d.lastSyncAt > 2 * 86_400_000;
  const sync = async () => {
    setBusy('sync');
    await attempt(() => send('POST', `${base}/gsc/sync`), 'Search data updated');
    setBusy('');
    g.reload();
  };

  const numbers = t && (
    <Stats className={g.loading ? 'opacity-70' : ''}>
      <Stat label="Clicks" value={compact(t.clicks)} delta={<Delta cur={t.clicks} prev={t.previous.clicks} />} />
      {ins!.ai && (
        <Stat
          label="From AI"
          value={compact(ins!.ai.clicks)}
          delta={ins!.ai.previous ? <Delta cur={ins!.ai.clicks} prev={ins!.ai.previous.clicks} /> : undefined}
          hint={
            ins!.ai.share === null
              ? "Clicks from Google's AI answers to this page"
              : `${ins!.ai.share}% of the clicks came from Google's AI answers`
          }
        />
      )}
      <Stat
        label="Shown"
        value={compact(t.impressions)}
        delta={<Delta cur={t.impressions} prev={t.previous.impressions} />}
        hint="How many times you stood on a page of results"
      />
      <Stat
        label="Click rate"
        value={`${t.ctr}%`}
        delta={<Delta cur={t.ctr} prev={t.previous.ctr} unit="pt" />}
        hint="Of the people who saw you, how many pressed"
      />
      <Stat
        label="Place"
        value={t.position || '–'}
        delta={<Sign now={t.position} before={t.previous.position} as={pos} />}
        hint="The average place on Google. 1 is the first result."
      />
    </Stats>
  );
  const why = ins?.available && <WhyClicks page={page || undefined} />;
  const newest = ins?.available && ins.fresh && ins.fresh.length + (ins.revised?.length ?? 0) > 0 && (
    <Newest days={ins.fresh} revised={ins.revised ?? []} />
  );
  const searches = ins?.available && <InsightTabs ins={ins} currency={ins.currency ?? site.currency} />;
  /** How fresh this is, and the keys for it, at the foot: it is the last thing anybody comes here for. */
  const foot = (
    <div className="flex items-center gap-1 px-1 text-[15px] text-muted">
      {d.status !== 'error' && (
        <span
          title={[d.property?.replace(/^sc-domain:/, ''), d.account && `as ${d.account}`].filter(Boolean).join(', ')}
        >
          <Status tone={d.syncing ? 'live' : stale ? 'warning' : 'good'}>
            {d.syncing ? 'Importing' : d.lastSyncAt ? timeAgo(d.lastSyncAt) : 'Connected'}
          </Status>
        </span>
      )}
      {ins?.available && (
        <InfoTip side="right">
          {ins.window?.note} {ins.estimates}
        </InfoTip>
      )}
      {isAdmin && (
        <span className="ml-auto flex items-center">
          {d.property && (
            <button
              type="button"
              onClick={() => void sync()}
              disabled={busy === 'sync'}
              aria-label="Sync now"
              title="Sync now"
              className="press grid h-10 w-10 place-items-center rounded-full hover:bg-hover hover:text-ink"
            >
              {busy === 'sync' ? <Spinner /> : <Icon name="refresh" size={17} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setDisconnect(true)}
            className="press h-10 rounded-full px-3 hover:bg-hover hover:text-ink"
          >
            Disconnect
          </button>
        </span>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {(d.status === 'error' || stale || page) && (
        <div className="flex flex-wrap items-center gap-2 text-[15px]">
          {d.status === 'error' && <Status tone="critical">{d.error || 'Sync failed'}</Status>}
          {stale && (
            <Status tone="warning">{`Google hasn't answered since ${shortDate(d.lastSyncAt!)}: these numbers stop there`}</Status>
          )}
          {page && (
            <button
              type="button"
              onClick={() =>
                navigate({ filters: Object.fromEntries(Object.entries(route.filters).filter(([k]) => k !== 'page')) })
              }
              className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-surface px-3 font-mono shadow-[var(--card-shadow)]"
              aria-label={`Only ${page}. Show all pages`}
            >
              {page}
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
      )}

      {!d.property ? (
        <Card
          title="Which Search Console property is this site?"
          subtitle={`We could not match ${site.domain} automatically.`}
        >
          {isAdmin && d.can_add && (
            // To the four steps on Connect, which opens Google's sign-in when that is the next one.
            <button
              type="button"
              onClick={() => navigate({ view: 'grow', params: { tab: 'connect', found: 'google' } })}
              className="mb-4 inline-flex h-10 items-center rounded-xl bg-s1 px-4 text-[16px] font-semibold text-on-s1 hover:opacity-90"
            >
              Add this site to Google for me
            </button>
          )}
          {(d.properties ?? []).length ? (
            <div className="flex flex-wrap gap-2">
              <Select
                defaultValue=""
                disabled={!isAdmin || busy === 'prop'}
                onChange={async (e) => {
                  if (!e.target.value) return;
                  setBusy('prop');
                  await attempt(
                    () => send('POST', `${base}/gsc/property`, { property: e.target.value }),
                    'Property saved. Importing…',
                  );
                  setBusy('');
                  g.reload();
                }}
                className="max-w-md"
              >
                <option value="">Choose a property…</option>
                {d.properties!.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <p className="text-[16px] text-ink-2">
              This Google account has no Search Console properties.{' '}
              {d.can_add ? 'Press the button above, or add' : 'Add'} {site.domain} in{' '}
              <a
                href="https://search.google.com/search-console"
                target="_blank"
                rel="noreferrer"
                className="text-s1 underline"
              >
                Search Console
              </a>{' '}
              first, then connect again.
            </p>
          )}
        </Card>
      ) : !ins?.available ? (
        <div className="card">
          <Empty icon="seo" title={d.syncing ? 'Importing your last 90 days of searches…' : 'No search data yet'}>
            {d.syncing ? 'This takes a minute or two. The page updates by itself.' : ins?.note}
          </Empty>
        </div>
      ) : (
        <Panes
          id="seo"
          panes={[
            {
              key: 'numbers',
              label: 'Clicks',
              icon: 'barChart',
              body: (
                <>
                  {numbers}
                  {why}
                </>
              ),
            },
            { key: 'searches', label: 'Searches', icon: 'search', body: searches },
            newest && { key: 'newest', label: 'Newest', icon: 'history', body: newest },
          ]}
        />
      )}

      <SemrushPages />
      {foot}

      <Confirm
        open={disconnect}
        onClose={() => setDisconnect(false)}
        title="Disconnect Search Console?"
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (await attempt(() => send('DELETE', `${base}/gsc`), 'Search Console disconnected')) g.reload();
        }}
      >
        RankTape stops importing search data and removes what it imported. You can connect again any time.
      </Confirm>
    </div>
  );
}
