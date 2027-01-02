import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ToGoogle } from '../../components/ToGoogle';
import { withGoogle } from '../../components/googleWord';
import { ApiError, getJSON, send, toast } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { BrandIcon, LogoTile, OrgIcon, SiteIcon } from '../../components/logos';
import { Lines } from '../../components/Lines';
import { Panes, type PaneDef } from '../../components/Panes';
import { InfoTip, LiveDot } from '../../components/ui';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { CopyPrompt, useCli } from './shared';
import { usePageMap } from './PageMap';
import { usePrivateAreas } from './PrivateAreas';
import type { PageState, SitemapCheck, SitemapPage } from './types';

type Lane = 'all' | 'ok' | 'problem' | 'not-listed';

const WORD: Record<PageState, string> = {
  waiting: 'Checking',
  ok: 'Works',
  broken: 'Broken',
  moved: 'Moved',
  hidden: 'Hidden from search',
};

const inLane = (p: SitemapPage, lane: Lane) =>
  lane === 'all'
    ? true
    : lane === 'ok'
      ? p.state === 'ok'
      : lane === 'problem'
        ? p.state === 'broken' || p.state === 'moved' || p.state === 'hidden'
        : p.google === 'not-listed';

/**
 * One square for every page. A small site gets comfortable squares, a big one smaller squares that fill the
 * row.
 */
function Wall({
  pages,
  lane,
  selected,
  onSelect,
}: {
  pages: SitemapPage[];
  lane: Lane;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  const n = pages.length;
  const size = n <= 60 ? 48 : n <= 150 ? 34 : n <= 350 ? 22 : 14;
  return (
    <div
      className="grid gap-[3px]"
      style={{ gridTemplateColumns: `repeat(auto-fill, ${n <= 60 ? `${size}px` : `minmax(${size}px, 1fr)`})` }}
    >
      {pages.map((p, i) => {
        const on = inLane(p, lane);
        return (
          <button
            key={p.path + i}
            type="button"
            title={`${p.path}: ${p.why ?? WORD[p.state]}${p.since ? ' · new' : ''}`}
            aria-label={`${p.path}: ${p.why ?? WORD[p.state]}${p.since ? ' · new' : ''}`}
            onClick={() => onSelect(p.path)}
            className={`wall-tile is-${p.state} ${p.google === 'not-listed' ? 'not-listed' : ''} ${p.since ? 'is-new' : ''} ${on ? '' : 'is-off'} ${selected === p.path ? 'is-picked' : ''}`}
            style={{ '--d': `${Math.min(i, 160) * 9}ms` } as React.CSSProperties}
          />
        );
      })}
    </div>
  );
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

/** Where every page is in Google, and beside it the site's own sitemap and the pages only its owner opens. */
export function PagesTab(p: { initial: SitemapCheck | null; siteId: string; onChange: () => void }) {
  const { has, map, ask, fix } = usePageMap();
  const phone = usePhone();
  const list = useSitemap(p, Boolean(has));
  const mine = usePrivateAreas();
  const pane = (key: string, label: string, icon: string, body: ReactNode): PaneDef | null =>
    body ? { key, label, icon, body } : null;
  // On a computer two columns of their own, so a short card never leaves a hole beside a long one.
  const pair = (body: ReactNode[]) => <div className="min-w-0 space-y-4">{body}</div>;
  const [left, right] = [[ask, mine].filter(Boolean), [fix, list].filter(Boolean)];
  return (
    <div className="space-y-4">
      <Panes
        id="pages"
        panes={[
          pane('map', 'In Google', 'globe', map),
          ...(phone
            ? [
                pane('ask', 'Ask', 'search', ask),
                pane('fix', 'Fix', 'check', fix),
                pane('sitemap', 'Sitemap', 'note', list),
                pane('private', 'Private', 'lock', mine),
              ]
            : [
                pane(
                  'rest',
                  'Ask',
                  'search',
                  left.length && right.length ? (
                    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                      {pair(left)}
                      {pair(right)}
                    </div>
                  ) : (
                    pair([...left, ...right])
                  ),
                ),
              ]),
        ]}
      />
    </div>
  );
}

/** The site's own list of its pages: nothing at all when it has none and our map is one. */
function useSitemap(
  { initial, siteId, onChange }: { initial: SitemapCheck | null; siteId: string; onChange: () => void },
  mapped: boolean,
): ReactNode {
  const { me, base, canEdit, isAdmin, isDemo, site } = useApp();
  const cli = useCli();
  const [check, setCheck] = useState<SitemapCheck | null>(initial);
  const [lane, setLane] = useState<Lane>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const started = useRef(false);

  const running = check?.state === 'running';
  // Show the pages as they answer.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      void getJSON<SitemapCheck | null>(`${base}/grow/sitemap`).then((c) => {
        if (!c) return;
        setCheck(c);
        if (c.state !== 'running') onChange();
      });
    }, 600);
    return () => clearInterval(t);
  }, [running, base, onChange]);

  const start = async () => {
    try {
      setCheck(await send<SitemapCheck>('POST', `${base}/grow/sitemap/check`));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };

  // First visit: nothing to press, it just starts. Every visit after: the list is compared again, and checked
  // in full when a page was added or removed, so the count is never the one from last week.
  useEffect(() => {
    if (isDemo || started.current) return;
    started.current = true;
    if (!initial) {
      if (canEdit) void start();
      return;
    }
    void send<{ check: SitemapCheck | null }>('POST', `${base}/grow/sitemap/freshen`)
      .then((r) => r.check && setCheck(r.check))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, canEdit, isDemo]);
  // A check started elsewhere (after a deploy, or by the hourly watch) fills in here too.
  useLiveEvent<{ type: string; state?: string }>(isDemo ? null : base, 'grow', (m) => {
    if (m.type !== 'sitemap') return;
    void getJSON<SitemapCheck | null>(`${base}/grow/sitemap`).then((c) => {
      if (!c) return;
      setCheck(c);
      if (c.state !== 'running') onChange();
    });
  });

  const tellBing = async () => {
    setBusy('bing');
    try {
      const r = await send<{ added: number }>('POST', `${base}/grow/sitemap/tell-bing`);
      toast(`${r.added} pages are on their way to Bing.`);
      setCheck(await getJSON<SitemapCheck | null>(`${base}/grow/sitemap`));
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy('');
  };

  const tellGoogle = async () => {
    setBusy('google');
    try {
      await send('POST', `${base}/grow/sitemap/tell-google`);
      toast('Google has your sitemap.');
      setCheck(await getJSON<SitemapCheck | null>(`${base}/grow/sitemap`));
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy('');
  };

  const pages = check?.pages ?? [];
  const counts = useMemo(() => {
    const ok = pages.filter((p) => p.state === 'ok').length;
    const problems = pages.filter((p) => p.state === 'broken' || p.state === 'moved' || p.state === 'hidden').length;
    return { ok, problems, notListed: pages.filter((p) => p.google === 'not-listed').length };
  }, [pages]);
  const picked_ = pages.find((p) => p.path === picked) ?? null;
  const problems = pages.filter((p) => p.state !== 'ok' && p.state !== 'waiting');
  const fresh = pages.filter((p) => p.since);
  const gone = check?.gone ?? [];
  const google = check?.google;
  const gsm = google?.sitemap;
  const connectUrl = (submit: boolean) => `${base}/gsc/connect?back=grow${submit ? '&submit=1' : ''}`;

  const wait = (title: string, says: string, more?: ReactNode) => (
    <section className="card rise grid justify-items-center gap-3 px-6 py-12 text-center">
      <LogoTile size={52} className="rounded-[16px]">
        <SiteIcon domain={site.domain} size={28} />
      </LogoTile>
      <h2 className="text-[22px] font-semibold tracking-tight">{title}</h2>
      {says && <p className="max-w-sm text-[16px] text-muted">{says}</p>}
      {more}
    </section>
  );
  const again = canEdit && !isDemo && (
    <button
      type="button"
      onClick={() => void start()}
      className="press inline-flex h-10 items-center gap-2 rounded-xl bg-hover px-4 text-[16px] font-medium"
    >
      <Icon name="refresh" size={14} /> {check ? 'Check again' : 'Check my sitemap'}
    </button>
  );
  if (!check) return wait('Your sitemap', isDemo ? 'Not checked yet.' : '', again);

  // No sitemap at all, and none needed: the map above is one.
  if (!running && !check.found && mapped) return null;
  // Nobody could look, so nothing is known about a sitemap: not that it is missing either.
  if (!running && !check.found && (check.shut || check.state === 'failed'))
    return wait(
      check.shut ? 'Your site did not open' : 'We could not finish looking',
      check.shut ? `${check.shut.why.replace(/\.$/, '')}. We try again by ourselves.` : 'That was us, not you.',
      again,
    );
  if (!running && !check.found) {
    return wait(
      'No sitemap found',
      "It's the list of pages that tells Google what you have.",
      <div className="flex flex-wrap justify-center gap-2">
        <CopyPrompt
          primary
          text={`Add a sitemap to ${site.domain}: generate /sitemap.xml with every public page, and add a Sitemap line to robots.txt. Use my framework's own way of doing this if it has one. Don't change any design. Work on a local branch and don't deploy. Then run \`${cli} test http://localhost:<your port> --site ${site.domain}\`.`}
          label="Copy for my AI"
        />
        {again}
      </div>,
    );
  }

  const tile = (state: string, word: string, extra = '') => (
    <span className="mt-1.5 flex items-center gap-2">
      <span className={`wall-tile is-${state} ${extra} h-3.5 w-3.5`} style={{ animation: 'none' }} /> {word}
    </span>
  );
  const lanes: Array<[Lane, ReactNode, string, string]> = [
    ['all', (check.total || pages.length).toLocaleString('en-US'), 'pages', 'In your sitemap'],
    ['ok', counts.ok.toLocaleString('en-US'), 'work', 'Work'],
    ['problem', counts.problems.toLocaleString('en-US'), 'broken', 'Have a problem'],
    [
      'not-listed',
      google?.inspected ? `${pct(google.listed, google.inspected)}%` : '–',
      'Google',
      google?.inspected ? `On Google (${google.inspected} asked). Press to see the ones that aren't` : 'On Google',
    ],
  ];
  const act =
    'press inline-flex h-10 shrink-0 items-center rounded-xl bg-s1 px-3.5 text-[15px] font-semibold text-on-s1 disabled:opacity-40';
  const shown = problems.length > 0 || check.missing.length > 0;
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="Your sitemap">
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">Your sitemap</h2>
        <InfoTip>
          The list your site gives to search engines.{' '}
          {check.finishedAt
            ? `Checked ${timeAgo(Math.max(check.comparedAt ?? 0, check.finishedAt))}, and it keeps itself up to date.`
            : ''}
          {tile('ok', 'Works')}
          {google?.inspected ? tile('ok', 'Not on Google yet', 'not-listed') : null}
          {tile('broken', 'Broken')}
          {tile('moved', 'Moved')}
          {tile('hidden', 'Hidden from search')}
        </InfoTip>
        <span className="flex-1" />
        {canEdit && !isDemo && !running && (
          <button
            type="button"
            onClick={() => void start()}
            aria-label="Check again"
            title="Check again"
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            <Icon name="refresh" size={17} />
          </button>
        )}
      </header>
      <div className="heaps four" role="tablist" aria-label="Your sitemap">
        {lanes.map(([key, n, word, says]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={lane === key}
            aria-label={`${says}: ${typeof n === 'string' ? n : ''}`}
            title={says}
            disabled={key === 'not-listed' && !google?.inspected}
            onClick={() => setLane(key)}
            className="heap press"
          >
            <b className={`num ${key === 'problem' && counts.problems ? 'text-down-bad' : ''}`}>{n}</b>
            <span>{word}</span>
          </button>
        ))}
      </div>
      {running && (
        <div className="my-3" role="status">
          <div className="mb-2 flex items-center gap-2 text-[15px]">
            <LiveDot />
            <span className="tnum font-medium">
              {check.checked} / {pages.length || '…'}
            </span>
          </div>
          <div className="h-[3px] overflow-hidden rounded-full bg-s1-bar">
            <div
              className="h-full rounded-full bg-s1 transition-[width] duration-500"
              style={{ width: `${pct(check.checked, pages.length)}%` }}
            />
          </div>
        </div>
      )}
      {!running && check.shut && (
        <p className="my-2 flex items-center gap-2 text-[15px] text-muted" title={check.shut.why}>
          <i className="h-2 w-2 shrink-0 rounded-full bg-[var(--down-bad)]" aria-hidden />
          Your site did not open {timeAgo(check.shut.at)}. These are from {timeAgo(check.finishedAt ?? check.startedAt)}
          .
        </p>
      )}
      <div className="mt-2">
        <Wall pages={pages} lane={lane} selected={picked} onSelect={(p) => setPicked(p === picked ? null : p)} />
      </div>
      {check.total > pages.length && (
        <p className="mt-2 text-[15px] text-muted">
          The first {pages.length} of {check.total}
        </p>
      )}
      {picked_ && (
        <div className="feed-in mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-[var(--sunken)] px-3 py-2.5 text-[15px]">
          <a
            href={`${new URL(check.sources[0] ?? `https://${site.domain}`).origin}${picked_.path}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
          >
            <span className="truncate">{picked_.path}</span> <Icon name="external" size={13} />
          </a>
          <span className="text-muted">
            {picked_.why ?? (picked_.google === 'listed' ? 'On Google' : WORD[picked_.state])}
          </span>
        </div>
      )}
      {!running && (fresh.length > 0 || gone.length > 0) && (
        <Lines
          rows={[...fresh.map((p) => ({ path: p.path, on: true })), ...gone.map((g) => ({ path: g.path, on: false }))]}
          id={(p) => `${p.on}${p.path}`}
          icon={(p) => (
            <Icon name={p.on ? 'plus' : 'minus'} size={16} className={p.on ? 'text-up-good' : 'text-muted'} />
          )}
          name={(p) => p.path}
          first={3}
          cols={[
            {
              key: 'on',
              w: 48,
              get: (p) => (p.on ? 'New' : 'Left'),
              title: (p) => (p.on ? 'New in your sitemap this week' : 'Left your sitemap'),
            },
          ]}
        />
      )}
      {!running && shown && (
        <div className="mt-3 border-t border-[var(--border)] pt-2">
          {problems.length > 0 && (
            <>
              <h3 className="flex min-h-10 items-center justify-between gap-2 text-[16px] font-semibold">
                {problems.length} to fix
                <CopyPrompt
                  icon
                  id="sitemap-fix"
                  label="Put them right"
                  text={`These pages in the sitemap of ${site.domain} have a problem:\n${problems
                    .slice(0, 40)
                    .map((p) => `- ${p.path}: ${p.why ?? WORD[p.state]}`)
                    .join(
                      '\n',
                    )}\n\nFix each one: repair broken pages or take them out of the sitemap, list the final address instead of one that moves, and either remove "noindex" or take the page out of the sitemap. Don't change any design. Work on a local branch and don't deploy.`}
                />
              </h3>
              <Lines
                rows={problems}
                id={(p) => p.path}
                icon={(p) => <span className={`wall-tile is-${p.state} h-3.5 w-3.5`} style={{ animation: 'none' }} />}
                name={(p) => p.path}
                first={4}
                cols={[
                  {
                    key: 'why',
                    w: 130,
                    phone: 84,
                    get: (p) => <span className="truncate">{p.why ?? WORD[p.state]}</span>,
                    title: (p) => p.why ?? WORD[p.state],
                  },
                ]}
              />
            </>
          )}
          {check.missing.length > 0 && (
            <>
              <h3 className="flex min-h-10 items-center justify-between gap-2 text-[16px] font-semibold">
                {check.missing.length} people open, not listed
                <CopyPrompt
                  icon
                  id="sitemap-missing"
                  label="List them"
                  text={`Real visitors open these pages on ${site.domain}, and they are not in the sitemap:\n${check.missing.map((p) => `- ${p}`).join('\n')}\n\nAdd the public ones to the sitemap, and leave out anything private like account or checkout pages. Work on a local branch and don't deploy.`}
                />
              </h3>
              <Lines rows={check.missing} id={(p) => p} name={(p) => p} first={4} cols={[]} />
            </>
          )}
        </div>
      )}
      {!running && (
        <ul className="mt-3 border-t border-[var(--border)] pt-2">
          <li
            className="line-row"
            title={
              gsm?.submitted
                ? gsm.lastRead
                  ? `Google read it ${timeAgo(new Date(gsm.lastRead).getTime())}${gsm.errors ? `, ${gsm.errors} errors` : ''}`
                  : gsm.pending
                    ? 'Waiting for Google to read it'
                    : 'Submitted'
                : undefined
            }
          >
            <OrgIcon org="Google" size={22} />
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium">
              {withGoogle(gsm?.submitted ? 'Google has it' : 'Tell Google')}
            </span>
            {gsm?.submitted ? (
              <Icon name="check" size={18} className="shrink-0 text-up-good" />
            ) : !google?.connected || !google.canSubmit ? (
              isAdmin &&
              !isDemo && (
                <ToGoogle checking={me?.features.googleChecking} href={connectUrl(true)} className={act}>
                  {google?.connected ? 'Allow sending' : 'Connect'}
                </ToGoogle>
              )
            ) : (
              canEdit &&
              !isDemo && (
                <button type="button" disabled={busy === 'google'} onClick={() => void tellGoogle()} className={act}>
                  Send it
                </button>
              )
            )}
          </li>
          <li
            className="line-row"
            title={check.bing.ready ? `${check.bing.waiting} waiting` : 'One small file, then it runs by itself'}
          >
            <BrandIcon name="Bing" size={22} />
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium">
              {check.bing.told > 0 ? `Bing knows ${check.bing.told.toLocaleString('en-US')} pages` : 'Tell Bing'}
            </span>
            {check.bing.ready ? (
              canEdit &&
              !isDemo && (
                <button type="button" disabled={busy === 'bing'} onClick={() => void tellBing()} className={act}>
                  Send pages
                </button>
              )
            ) : (
              <a
                href={`?site=${encodeURIComponent(siteId)}&view=grow&tab=launch`}
                className="press inline-flex h-10 shrink-0 items-center rounded-xl bg-hover px-3.5 text-[15px] font-medium"
              >
                Set up
              </a>
            )}
          </li>
        </ul>
      )}
    </section>
  );
}
