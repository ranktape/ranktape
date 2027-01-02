import { useMemo, useState, type CSSProperties } from 'react';
import { send, useData, type Point } from '../api';
import { columnsOf } from '../columns';
import { useLiveEvent } from '../live';
import { useApp } from '../context';
import { THAN } from '../dayline';
import { agoShort, compact, shortDate, timeAgo } from '../format';
import { Columns } from '../components/Columns';
import { GhostPages } from '../components/GhostPages';
import { InOrder } from '../inOrder';
import { usePhone } from '../media';
import { shownDays } from '../newsite';
import { todayIn } from '../period';
import { navigate, statsQuery } from '../router';
import { Icon } from '../components/icons';
import { Change, CountUp, RowBar } from '../components/kit';
import { LogoTile, OrgIcon } from '../components/logos';
import { Panes } from '../components/Panes';
import { AskAiButton } from '../components/setup';
import { InfoTip, LiveDot, Short, Spinner } from '../components/ui';

/**
 * AI crawls: every time an AI or search company reads a page of the site, including the moment ChatGPT or
 * Claude opens a page because someone asked about it. Click a company to see only its reads, click a page to
 * see who read it. Reads are never counted as visits.
 */

interface Read {
  at: number;
  org: string;
  bot: string;
  purpose: string;
  path: string;
  status: number;
  verified: number;
}

interface Report {
  reads: number;
  /** null: nobody was reporting reads for all of the days these are held against */
  readsBefore: number | null;
  daily_before?: Array<{ day: string; reads: number }> | null;
  pages: number;
  orgs: number;
  verified: number;
  fake: number;
  missing: number;
  bots: Array<{
    org: string;
    bot: string;
    purpose: string;
    reads: number;
    pages: number;
    last: number;
    checked: number;
    fake: number;
    missing: number;
  }>;
  daily: Array<{ day: string; org: string; reads: number }>;
  /** every day of the dates, and the site's first visit ever (ms) */
  days?: string[];
  first_visit_at?: number | null;
  pagesRead: Array<{ path: string; reads: number; orgs: string[]; last: number; missing: number }>;
  recent: Read[];
  unread: Array<{ path: string; views: number }>;
  capture?: { edgeAt?: number; checkAt?: number; checkOk?: boolean };
  reads_command?: string;
}

/** Why it read, as a picture. */
const WHY = [
  { key: 'user_fetch', icon: 'user', word: 'Asked', says: 'Opened it because someone asked' },
  { key: 'search', icon: 'search', word: 'Answers', says: 'Reads you to find you for answers' },
  { key: 'training', icon: 'learn', word: 'Training', says: 'Learns from you' },
];

export default function Crawls() {
  const { base, site, route } = useApp();
  const q = useData<Report>(`${base}/ai/crawls?${statsQuery(route)}`);
  const r = q.data;
  const phone = usePhone();
  const [org, setOrg] = useState<string | null>(null);
  const [page, setPage] = useState<string | null>(null);
  const [live, setLive] = useState<Read[]>([]);
  const [moment, setMoment] = useState<{ org: string; path: string; at: number } | null>(null);

  // Every read as it lands, and the big moment: an AI opening a page because someone just asked about the
  // site.
  useLiveEvent<{ at: number; bot: string; org: string; purpose: string; path: string }>(base, 'read', (e) =>
    setLive((l) => [{ ...e, status: 200, verified: 1 }, ...l].slice(0, 20)),
  );
  useLiveEvent<{ at: number; org: string; path: string }>(base, 'ai-read', (e) =>
    setMoment({ org: e.org, path: e.path, at: e.at }),
  );

  const recent = useMemo(() => {
    const all = [...live, ...(r?.recent ?? [])];
    return all.filter((x) => (!org || x.org === org) && (!page || x.path === page)).slice(0, 14);
  }, [live, r, org, page]);

  if (!r) return <div className="grid h-60 place-items-center text-muted">{q.error ?? <Spinner />}</div>;

  const byOrg = groupOrgs(r.bots);
  const pages = r.pagesRead.filter((p) => !org || p.orgs.includes(org));
  const maxPage = Math.max(...pages.map((p) => p.reads), 1);
  const maxOrg = Math.max(...byOrg.map((o) => o.reads), 1);
  const fromServer = Boolean(r.capture?.edgeAt && Date.now() - r.capture.edgeAt < 14 * 86_400_000);
  // Nothing seen, and nothing that could show us ChatGPT's and Claude's readers: that is "we can't see",
  // never "0".
  const blind = !fromServer && r.reads === 0 && live.length === 0;

  /** how many, more or less than before, and each day beside the one it is held against */
  const reads = (
    <section className="card rise min-w-0 p-4 sm:p-5" style={{ '--i': 0 } as CSSProperties}>
      <header className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="truncate text-[19px] font-semibold tracking-[-0.015em]">Read by AI</h2>
        {fromServer && (
          <span
            className="flex items-center gap-1.5 text-[15px] text-muted"
            title={`Reading live from your server. Last report ${timeAgo(r.capture?.edgeAt)}`}
          >
            <LiveDot /> {agoShort(r.capture!.edgeAt!)}
          </span>
        )}
      </header>
      {blind ? (
        <>
          <div className="num mt-2 text-[44px] text-faint">–</div>
          <p className="mt-2 text-[16px] text-muted">We can't see these yet. Your site has to tell us.</p>
        </>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="num text-[44px] sm:text-[52px]">
              <CountUp value={r.reads} format={compact} />
            </span>
            {r.readsBefore !== null && <Change cur={r.reads} prev={r.readsBefore} />}
            {r.fake > 0 && (
              <span
                className="tnum ml-auto text-[15px] font-medium text-down-bad"
                title="Reads using a company's name from addresses that company doesn't publish"
              >
                {compact(r.fake)} fake
              </span>
            )}
          </div>
          <Days r={r} tz={site.timezone} height={phone ? 200 : 190} />
        </>
      )}
      {moment && (
        <div
          key={moment.at}
          className="step-in mt-4 flex items-center gap-2.5 rounded-[12px] bg-[var(--hover)] px-3 py-2.5 text-[16px]"
        >
          <LiveDot />
          <OrgIcon org={moment.org} size={18} />
          <span
            className="min-w-0 truncate font-mono text-[15px]"
            title={`${moment.org} just read ${moment.path || '/'}`}
          >
            {moment.path || '/'}
          </span>
        </div>
      )}
    </section>
  );

  const who = (
    <section className="card rise min-w-0 p-3" style={{ '--i': 2 } as CSSProperties}>
      <h3 className="mb-1 flex items-center justify-between px-1 card-h">
        Who reads you
        {org && (
          <button
            type="button"
            onClick={() => setOrg(null)}
            className="press flex h-8 items-center gap-1 rounded-full bg-hover px-3 text-[15px] font-medium text-ink"
          >
            {org}
            <Icon name="x" size={13} />
          </button>
        )}
      </h3>
      {byOrg.length === 0 ? (
        <p className="px-1 py-6 text-center text-[16px] text-muted">Nobody in these dates.</p>
      ) : (
        <ul>
          {byOrg.map((o) => (
            <li key={o.org}>
              <button
                type="button"
                onClick={() => setOrg((x) => (x === o.org ? null : o.org))}
                aria-pressed={org === o.org}
                title={o.bots
                  .map(
                    (b) =>
                      `${b.bot}: ${b.reads} reads${b.checked ? `, ${b.checked} from ${o.org}'s own addresses` : ''}${b.fake ? `, ${b.fake} fake` : ''}`,
                  )
                  .join('\n')}
                className="press flex h-[50px] w-full items-center gap-3 rounded-[12px] px-2 text-left hover:bg-hover aria-pressed:bg-hover-strong"
              >
                <LogoTile size={32} className="rounded-[10px]">
                  <OrgIcon org={o.org} size={17} />
                </LogoTile>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16px] font-medium leading-tight">{o.org}</span>
                  <RowBar under w={(o.reads / maxOrg) * 100} hue="var(--c-ai)" />
                </span>
                {o.fake > 0 && (
                  <span className="tnum shrink-0 text-[15px] font-medium text-down-bad">{compact(o.fake)} fake</span>
                )}
                <span className="flex shrink-0 gap-1.5 text-ink-2">
                  {WHY.map((w) => (
                    <span
                      key={w.key}
                      className={o.purposes.includes(w.key) ? '' : 'opacity-0'}
                      title={o.purposes.includes(w.key) ? w.says : undefined}
                    >
                      <Icon name={w.icon} size={16} />
                    </span>
                  ))}
                </span>
                <span className="tnum w-[52px] shrink-0 text-right text-[16px] font-semibold">{compact(o.reads)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {byOrg.length > 0 && (
        <p className="list-key mt-1">
          {WHY.map((w) => (
            <span key={w.key} title={w.says}>
              <Icon name={w.icon} size={15} /> {w.word}
            </span>
          ))}
        </p>
      )}
    </section>
  );

  const pagesRead = (
    <section className="card rise min-w-0 p-3" style={{ '--i': 3 } as CSSProperties}>
      <h3 className="mb-1 flex items-center justify-between px-1 card-h">
        Pages read
        {page && (
          <button
            type="button"
            onClick={() => setPage(null)}
            className="press flex h-8 max-w-[60%] items-center gap-1 rounded-full bg-hover px-3 font-medium text-ink"
          >
            <span className="truncate font-mono text-[15px]">{page}</span>
            <Icon name="x" size={13} />
          </button>
        )}
      </h3>
      <Short rows={pages} first={byOrg.length > 6 ? 7 : 6}>
        {(rows) => (
          <ul>
            {rows.map((p) => (
              <li key={p.path}>
                <button
                  type="button"
                  onClick={() => setPage((x) => (x === p.path ? null : p.path))}
                  aria-pressed={page === p.path}
                  title={`Last read ${timeAgo(p.last)}${p.missing ? ` · ${p.missing} broken` : ''}`}
                  className="press flex h-[50px] w-full items-center gap-3 rounded-[10px] px-2 text-left hover:bg-hover aria-pressed:bg-hover-strong"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[15px] leading-tight">{p.path || '/'}</span>
                    <RowBar under w={(p.reads / maxPage) * 100} hue="var(--c-ai)" />
                  </span>
                  <span className="flex shrink-0 -space-x-1 max-sm:hidden">
                    {p.orgs.slice(0, 4).map((o) => (
                      <span
                        key={o}
                        className="grid h-[22px] w-[22px] place-items-center rounded-full bg-surface"
                        title={o}
                      >
                        <OrgIcon org={o} size={14} />
                      </span>
                    ))}
                  </span>
                  {p.missing > 0 && (
                    <span className="tnum shrink-0 text-[15px] font-medium text-down-bad">{p.missing} broken</span>
                  )}
                  <span className="tnum min-w-[48px] shrink-0 text-right text-[16px] font-semibold">
                    {compact(p.reads)}
                  </span>
                </button>
              </li>
            ))}
            {pages.length === 0 && (
              <li className="px-1 py-6 text-center text-[16px] text-muted">None in these dates.</li>
            )}
          </ul>
        )}
      </Short>
    </section>
  );

  const feed = (
    <section className="card rise min-w-0 p-3" style={{ '--i': 4 } as CSSProperties}>
      <h3 className="mb-1 flex items-center gap-2 px-1 card-h">
        <LiveDot /> As it happens
      </h3>
      <Short rows={recent} first={phone ? 10 : 6}>
        {(rows) => (
          <ul>
            {rows.map((x, i) => (
              <li
                key={`${x.at}:${x.bot}:${i}`}
                className={`flex h-[46px] items-center gap-3 px-1 ${i < live.length && !org && !page ? 'feed-in' : ''}`}
                title={`${x.bot}${x.verified === 1 ? `, from ${x.org}'s own published addresses` : ''}`}
              >
                <LogoTile size={30} className="rounded-[10px]">
                  <OrgIcon org={x.org} size={15} />
                </LogoTile>
                <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{x.path || '/'}</span>
                {x.verified === 2 && (
                  <span
                    className="shrink-0 text-[15px] font-medium text-down-bad"
                    title={`Uses ${x.org}'s name from an address ${x.org} doesn't publish`}
                  >
                    fake
                  </span>
                )}
                {x.status >= 400 && (
                  <span className="tnum shrink-0 text-[15px] font-medium text-down-bad">{x.status}</span>
                )}
                <span className="tnum w-[34px] shrink-0 text-right text-[15px] text-muted">{agoShort(x.at)}</span>
              </li>
            ))}
            {recent.length === 0 && (
              <li className="px-1 py-6 text-center text-[16px] text-muted">
                Nothing yet. Ask ChatGPT about {site.domain} and watch this.
              </li>
            )}
          </ul>
        )}
      </Short>
    </section>
  );

  const unread = r.unread.length > 0 && (
    <section className="card rise flex min-w-0 flex-col p-3" style={{ '--i': 5 } as CSSProperties}>
      <h3 className="mb-1 flex items-center gap-1 px-1 card-h">
        Never read
        <InfoTip side="left">
          Pages people visit, that no AI opened in these dates. An AI that hasn't read a page can't send anybody to it.
        </InfoTip>
      </h3>
      <ul>
        {r.unread.slice(0, 6).map((u) => (
          <li key={u.path}>
            <button
              type="button"
              onClick={() => navigate({ view: 'watch', params: { page: u.path } })}
              className="press flex h-[42px] w-full items-center gap-3 rounded-[10px] px-2 text-left hover:bg-hover"
              title={`${compact(u.views)} views by people. ${'See this page live'}`}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[15px]">{u.path || '/'}</span>
              <Icon name="eye" size={15} className="shrink-0 text-faint" />
              <span className="tnum shrink-0 text-[15px] text-ink-2">{compact(u.views)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-auto px-1 pt-3">
        <AskAiButton
          quiet
          request={`These pages of ${site.domain} get visitors, but no AI company read them recently: ${r.unread
            .slice(0, 8)
            .map((u) => u.path || '/')
            .join(
              ', ',
            )}. Make them easy for AI to read: robots.txt must allow GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User and PerplexityBot; each page's main text must be in the HTML without JavaScript; list them in sitemap.xml and llms.txt; link to them from the home page. Then deploy.`}
        />
      </div>
    </section>
  );

  // Once the site's own server reports, a small light says so in the corner of the first card; until then,
  // how to start it.
  const start = !fromServer && (
    <Capture base={base} domain={site.domain} command={r.reads_command} tested={r.capture} />
  );
  if (phone)
    return (
      <Panes
        id="crawls"
        panes={[
          {
            key: 'reads',
            label: 'Reads',
            icon: 'ai',
            body: (
              <>
                {reads}
                {start}
                {!blind && who}
              </>
            ),
          },
          !blind && {
            key: 'pages',
            label: 'Pages',
            icon: 'note',
            body: (
              <>
                {pagesRead}
                {unread}
              </>
            ),
          },
          !blind && { key: 'lost', label: 'Not found', icon: 'search', body: <GhostPages /> },
          !blind && { key: 'live', label: 'Live', icon: 'live', body: feed },
        ]}
      />
    );
  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-1 gap-4 ${start ? 'lg:grid-cols-[1.25fr_1fr]' : ''}`}>
        {reads}
        {start}
      </div>
      {!blind && (
        <InOrder waitMs={2500} className="relative flex flex-col gap-4">
          <GhostPages />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {who}
            {pagesRead}
          </div>
          <div className={`grid grid-cols-1 gap-4 ${unread ? 'lg:grid-cols-[1.25fr_1fr]' : ''}`}>
            {feed}
            {unread}
          </div>
        </InOrder>
      )}
    </div>
  );
}

/** One row per company: its bots together, newest read first among equals. */
function groupOrgs(bots: Report['bots']) {
  const m = new Map<
    string,
    { org: string; reads: number; fake: number; last: number; purposes: string[]; bots: Report['bots'] }
  >();
  for (const b of bots) {
    const o = m.get(b.org) ?? { org: b.org, reads: 0, fake: 0, last: 0, purposes: [], bots: [] };
    o.reads += b.reads - b.fake;
    o.fake += b.fake;
    o.last = Math.max(o.last, b.last);
    if (!o.purposes.includes(b.purpose)) o.purposes.push(b.purpose);
    o.bots.push(b);
    m.set(b.org, o);
  }
  return [...m.values()].sort((a, b) => b.reads - a.reads || b.last - a.last);
}

/** Reads each day, beside the day it is held against. */
function Days({ r, tz, height }: { r: Report; tz: string; height: number }) {
  const { route } = useApp();
  const made = useMemo(() => {
    const on = new Map<string, number>();
    for (const d of r.daily) on.set(d.day, (on.get(d.day) ?? 0) + d.reads);
    const point = (day: string, n: number): Point => ({ bucket: day, visitors: 0, pageviews: n, revenue: 0 });
    const days = shownDays(r.days, [...on.keys()], r.first_visit_at, tz);
    // A new site starts at its first day: the days it is held against start there too.
    const then = r.daily_before?.slice(-days.length);
    return columnsOf(
      days.map((day) => point(day, on.get(day) ?? 0)),
      then?.map((d) => point(d.day, d.reads)),
      'day',
      'pageviews',
      { today: todayIn(tz) },
    );
  }, [r, tz]);
  if (made.columns.length < 2 || !r.daily.length) return null;
  return (
    <div className="mt-3">
      <Columns
        columns={made.columns}
        each={made.each}
        hue="color-mix(in srgb, var(--c-ai) 52%, var(--surface))"
        height={height}
        format={compact}
        name="Reads by AI each day"
        than={THAN[route.period]}
      />
    </div>
  );
}

/**
 * Where reads come from. Googlebot and a few others run the tag, so those show anyway. ChatGPT's and Claude's
 * readers never run scripts: they show only once the site's own server reports them, which the owner's AI
 * turns on with one line. Once it's on, this says so in a few words.
 */
function Capture({
  base,
  domain,
  command,
  tested,
}: {
  base: string;
  domain: string;
  command?: string;
  tested?: Report['capture'];
}) {
  const [busy, setBusy] = useState(false);
  // A test that passed long ago proves nothing today: only a failed one is worth repeating. A pass shows as
  // live anyway, since the test's own read counts as a report for the next 14 days.
  const [result, setResult] = useState<boolean | null>(tested?.checkAt && !tested.checkOk ? false : null);
  const last = tested?.edgeAt;
  const test = async () => {
    setBusy(true);
    const r = await send<{ ok: boolean }>('POST', `${base}/ai/test`).catch(() => ({ ok: false }));
    setResult(r.ok);
    setBusy(false);
  };
  if (result === true)
    return (
      <section
        className="card rise flex items-center gap-2.5 p-5 text-[17px] font-semibold"
        style={{ '--i': 1 } as CSSProperties}
      >
        <LiveDot /> Reading live from your server
      </section>
    );
  return (
    <section className="card rise p-5" style={{ '--i': 1 } as CSSProperties}>
      <h3 className="text-[17px] font-semibold tracking-[-0.01em]">
        {last ? `Nothing from your server since ${shortDate(last)}` : 'See ChatGPT and Claude read you'}
      </h3>
      {last ? (
        <p className="mt-1 text-[15px] text-muted">
          Either no AI has read your site since, or the RankTape file is gone from it. Test it to know.
        </p>
      ) : null}
      <div className="mt-3 flex items-center gap-2">
        {['OpenAI', 'Anthropic', 'Perplexity'].map((o) => (
          <OrgIcon key={o} org={o} size={22} />
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {command && (
          <AskAiButton
            request={`Turn on AI reads for ${domain}: in the website's folder run ${command} and deploy. It adds one small file that tells RankTape when an AI reads a page; people never wait for it.`}
          />
        )}
        <button
          type="button"
          onClick={() => void test()}
          disabled={busy}
          className="press h-10 rounded-[12px] px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink disabled:opacity-60"
        >
          {busy ? 'Testing…' : 'Test it'}
        </button>
        {result === false && <span className="text-[15px] text-muted">Not reporting yet</span>}
      </div>
    </section>
  );
}
