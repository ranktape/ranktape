import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useData } from '../api';
import { BarRows, ScoreRing, type RankRow } from '../components/kit';
import { ChannelIcon, BrandIcon, DimIcon, LogoTile } from '../components/logos';
import { FlowRiver, type FlowData } from '../components/FlowRiver';
import { Rhythm } from '../components/Rhythm';
import { PostsCard } from '../components/posts';
import { MentionsCard } from '../components/mentions';
import { CopiesCard } from '../components/copies';
import { DomainsCard } from '../components/domains';
import { HandlesCard } from '../components/handles';
import {
  PlaceRow,
  SourceLogo,
  describeRow,
  firstSeen,
  shortName,
  type SourceRow,
  type SourcesData,
} from '../components/sources';
import { Icon } from '../components/icons';
import { openPane, Panes } from '../components/Panes';
import { Cell } from '../components/standing';
import type { ProxyView } from '../components/TrackingDomain';
import { Button, Input, Seg } from '../components/ui';
import { LineButton, useNobodyYet } from '../components/nothing';
import { useApp } from '../context';
import { channelLabel, compact, money } from '../format';
import { channelHue } from '../hues';
import { usePhone } from '../media';
import { navigate } from '../router';
import { InOrder, useInOrderReady } from '../inOrder';
import { useHidden } from '../components/HiddenAi';

/**
 * Where visitors came from, down to the exact link: every platform and website, from the visits themselves.
 * Works for every platform with nothing to connect. Logos and numbers first, words only where they help.
 */

type Show = 'all' | 'new' | 'money';

const SHOW: Array<[Show, string]> = [
  ['all', 'All'],
  ['new', 'New'],
  ['money', 'Earning'],
];

const TILE_COUNT = 8;

export default function Sources() {
  const { base, qs, site, route } = useApp();
  const data = useData<SourcesData>(`${base}/sources?${qs}`, 120_000);
  const [only, setOnly] = useState<string | null>(route.params.source ?? null);
  const [channel, setChannel] = useState<string | null>(null);
  const [show, setShow] = useState<Show>('all');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(12);
  const [allTiles, setAllTiles] = useState(false);
  const d = data.data;

  const rows = useMemo(() => {
    let list = d?.rows ?? [];
    if (only) list = list.filter((r) => r.source === only);
    if (channel) list = list.filter((r) => r.channel === channel);
    if (show === 'new') list = list.filter((r) => r.new && r.kind !== 'direct');
    if (show === 'money') list = list.filter((r) => r.revenue > 0).sort((a, b) => b.revenue - a.revenue);
    const term = q.trim().toLowerCase();
    if (term)
      list = list.filter((r) =>
        [r.source, r.host, r.path, r.campaign, r.tracked?.label, r.landing].some((v) =>
          v?.toLowerCase().includes(term),
        ),
      );
    // Direct says nothing about where people came from, so it goes last.
    return [...list.filter((r) => r.kind !== 'direct'), ...list.filter((r) => r.kind === 'direct')];
  }, [d, only, channel, show, q]);

  // On a site whose every source is new, "new" says nothing about any of them.
  const allNew = (d?.rows ?? []).filter((r) => r.kind !== 'direct').every((r) => r.new);
  const best = useMemo(() => {
    if (allNew) return null;
    const fresh = (d?.rows ?? []).filter(
      (r) => r.new && r.kind !== 'direct' && (!only || r.source === only) && (!channel || r.channel === channel),
    );
    return fresh.sort((a, b) => b.visitors - a.visitors)[0] ?? null;
  }, [d, only, channel, allNew]);

  const phone = usePhone();
  if (!d) {
    if (data.error)
      return (
        <div className="grid h-60 place-items-center text-muted">
          <p className="text-[16px]">{data.error}</p>
        </div>
      );
    // The shape of the page, not a spinner: whatever comes, the first card is this one.
    return (
      <section className="card min-h-[420px] p-3" aria-busy="true">
        <Title />
      </section>
    );
  }
  if (!d.rows.length) return <Waiting />;

  const named = d.platforms.filter((p) => p.source !== 'Direct');
  const tileCount = phone ? 12 : TILE_COUNT;
  const tiles = allTiles ? named : named.slice(0, tileCount);
  // The strip adds up the places of each platform. When each has only one, it would say what the list says,
  // twice.
  const strip = named.some((p) => d.rows.filter((r) => r.source === p.source).length > 1);
  const signs = d.platforms.some((p) => p.before !== undefined);
  const max = Math.max(...rows.filter((r) => r.kind !== 'direct').map((r) => Math.max(r.visitors, r.before ?? 0)), 1);
  const hasMoney = (d.rows ?? []).some((r) => r.revenue > 0);
  const channelRows: RankRow[] = d.channels.map((c) => ({
    key: c.channel,
    label: channelLabel(c.channel),
    icon: (
      <span className="text-ink-2">
        <ChannelIcon channel={c.channel} size={17} />
      </span>
    ),
    visitors: c.visitors,
    before: c.before,
    revenue: c.revenue,
    hue: channelHue(c.channel),
  }));
  const filtered = Boolean(only || channel);
  // Only the tabs that would show something else than "All", and no search box over a handful of rows.
  const tabs = SHOW.filter(([v]) => (v === 'new' ? !allNew : v === 'money' ? hasMoney : true) || v === show);
  const few = d.rows.length <= 8 && !q;
  const clear = () => {
    setOnly(null);
    setChannel(null);
  };
  /** Only this platform, or this kind: its links come to the front. */
  const see = (what: () => void) => {
    what();
    setLimit(30);
    openPane('sources', 'links');
  };

  const links = (
    <section className="card rise min-w-0 p-3" style={{ '--i': 2 } as CSSProperties}>
      <header className="mb-2 flex flex-wrap items-center gap-2 px-1">
        {!strip && <Title />}
        {tabs.length > 1 && (
          <Seg className="no-scrollbar" role="tablist">
            {tabs.map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={show === v} onClick={() => setShow(v)}>
                {label}
              </button>
            ))}
          </Seg>
        )}
        {filtered && (
          <button
            type="button"
            onClick={clear}
            className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-hover px-3 text-[15px] hover:bg-hover-strong"
          >
            {only ? shortName(only) : channelLabel(channel!)}
            <Icon name="x" size={13} />
          </button>
        )}
        {!few && (
          <div className="min-w-[140px] flex-1 max-sm:basis-full">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search"
              aria-label="Search links and websites"
            />
          </div>
        )}
      </header>
      {rows.length ? (
        <>
          <ul>
            {rows.slice(0, limit).map((r, i) => (
              <PlaceRow
                key={r.key}
                r={r}
                max={max}
                currency={site.currency}
                showMoney={hasMoney}
                signs={signs && show !== 'money'}
                i={i}
              />
            ))}
          </ul>
          {rows.length > limit && (
            <div className="mt-2 flex justify-center">
              <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 50)}>
                {Math.min(50, rows.length - limit)} more
              </Button>
            </div>
          )}
        </>
      ) : (
        <p className="px-2 py-12 text-center text-[16px] text-muted">
          {show === 'new'
            ? 'Nothing new in these dates.'
            : show === 'money'
              ? 'No sales in these dates.'
              : 'Nothing matches.'}
        </p>
      )}
    </section>
  );
  const kinds = (
    <>
      {best && <BestNew r={best} currency={site.currency} />}
      <section className="card rise p-3" style={{ '--i': 3 } as CSSProperties}>
        <BarRows
          rows={channelRows}
          currency={site.currency}
          limit={12}
          onSelect={(c) => see(() => setChannel(channel === c ? null : c))}
        />
      </section>
      <Known all={d.total.visitors} direct={d.total.direct} />
    </>
  );
  const river = (
    <River
      hue={(s) => channelHue(d.platforms.find((p) => p.source === s)?.channel ?? '')}
      onPick={(src) => {
        see(() => setOnly(src));
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }}
    />
  );
  // Who talks about the site, copies it, and holds its name: only what the whole site is about, never one
  // platform of it.
  const name = !only && [
    <MentionsCard key="m" />,
    <CopiesCard key="c" />,
    <DomainsCard key="d" />,
    <HandlesCard key="h" />,
  ];

  return (
    <Panes
      id="sources"
      panes={[
        strip && {
          key: 'platforms',
          label: 'Platforms',
          icon: 'grid',
          body: (
            <section className="card rise mb-4 overflow-hidden max-lg:mb-0" style={{ '--i': 0 } as CSSProperties}>
              <header className="flex h-[58px] items-center gap-2.5 px-4 max-lg:hidden sm:px-6">
                <h2 className="min-w-0 flex-1 truncate text-[19px] font-semibold tracking-[-0.015em]">
                  Where people come from
                </h2>
                {named.length > tileCount && (
                  <button
                    type="button"
                    onClick={() => setAllTiles(!allTiles)}
                    className="press rounded-full px-2.5 py-1 text-[15px] text-muted hover:bg-hover hover:text-ink"
                  >
                    {allTiles ? 'Fewer' : `All ${named.length}`}
                  </button>
                )}
              </header>
              <div
                data-guide="sources"
                className="platforms platforms-three no-scrollbar"
                style={{ '--cells': Math.min(TILE_COUNT, Math.max(4, tiles.length)) } as CSSProperties}
              >
                {tiles.map((p) => (
                  <Cell
                    key={p.source}
                    name={shortName(p.source)}
                    icon={<SourceLogo source={p.source} channel={p.channel} size={18} />}
                    n={p.visitors}
                    before={p.before ?? null}
                    made={!signs && p.revenue > 0 ? money(p.revenue, site.currency, { compact: true }) : ''}
                    title={p.revenue > 0 ? `${money(p.revenue, site.currency)} earned` : undefined}
                    w={(p.visitors / tiles[0]!.visitors) * 100}
                    hue={channelHue(p.channel)}
                    pressed={only === p.source}
                    onOpen={() => see(() => setOnly(only === p.source ? null : p.source))}
                  />
                ))}
              </div>
              {phone && named.length > tileCount && (
                <button
                  type="button"
                  onClick={() => setAllTiles(!allTiles)}
                  className="press h-12 w-full border-t border-line text-[16px] font-medium text-ink-2"
                >
                  {allTiles ? 'Fewer' : `All ${named.length}`}
                </button>
              )}
            </section>
          ),
        },
        !phone && {
          key: 'both',
          label: 'Links',
          icon: 'links',
          // What this screen is for comes first, and its answer is already here; the longer looks follow.
          body: (
            <div className="mb-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
              {links}
              <aside className="min-w-0 space-y-4 lg:sticky lg:top-[84px]">{kinds}</aside>
            </div>
          ),
        },
        phone && { key: 'links', label: 'Links', icon: 'links', body: links },
        phone && { key: 'kinds', label: 'Kinds', icon: 'barChart', body: kinds },
        // Each card shows once every card above it has its answer, so the page fills from the top and nothing
        // you are reading is pushed down (inOrder.tsx). They all still load at once.
        !phone && {
          key: 'rest',
          label: 'More',
          icon: 'more',
          body: (
            <InOrder>
              <PostsCard only={only} />
              <div className="grid grid-cols-1 gap-4 has-[>:nth-child(2)]:lg:grid-cols-2">
                {river}
                <WhenCard />
              </div>
              {name}
            </InOrder>
          ),
        },
        phone && { key: 'posts', label: 'Posts', icon: 'note', body: <PostsCard only={only} /> },
        phone && { key: 'river', label: 'Endings', icon: 'journeys', body: river },
        phone && { key: 'when', label: 'When', icon: 'calendar', body: <WhenCard /> },
        phone && name && { key: 'name', label: 'Your name', icon: 'user', body: <InOrder>{name}</InOrder> },
      ]}
    />
  );
}

const Title = () => (
  <h2 className="mr-auto min-w-0 truncate pb-1 pl-1 pt-1 text-[19px] font-semibold tracking-[-0.015em] text-ink">
    Where people come from
  </h2>
);

/** The newest place doing the most: the reason to open this screen again tomorrow. */
function BestNew({ r, currency }: { r: SourceRow; currency: string }) {
  const { title } = describeRow(r);
  const Tag = r.url ? 'a' : 'div';
  return (
    <Tag
      {...(r.url ? { href: r.url, target: '_blank', rel: 'noreferrer noopener' } : {})}
      title={firstSeen(r)}
      className={`card rise relative flex items-center gap-3 overflow-hidden p-4 ${r.url ? 'press' : ''}`}
      style={{ '--i': 1 } as CSSProperties}
    >
      <LogoTile size={40}>
        <SourceLogo source={r.source} host={r.host} channel={r.channel} size={19} />
      </LogoTile>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] text-muted">Best new place</span>
        <span className="block truncate text-[16px] font-semibold">{title}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="sign tnum" data-tone="good" data-sure>
          +{compact(r.visitors)}
        </span>
        {r.revenue > 0 && (
          <span className="tnum text-[15px] font-medium">{money(r.revenue, currency, { compact: true })}</span>
        )}
      </span>
    </Tag>
  );
}

/** How much of the traffic we can name, and what to do about the rest. */
function Known({ all, direct }: { all: number; direct: number }) {
  const { base, isAdmin } = useApp();
  const proxy = useData<ProxyView>(isAdmin ? `${base}/proxy` : null);
  const { hidden } = useHidden(800);
  const canHelp = proxy.data?.available && !proxy.data.domain && !proxy.data.blocked_reason;
  const key = (icon: string, says: string, why: string, go: () => void) => (
    <button
      type="button"
      onClick={go}
      title={why}
      className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-hover px-3 text-[15px] font-medium hover:bg-hover-strong"
    >
      <Icon name={icon} size={15} />
      {says}
    </button>
  );
  return (
    <section
      className="card rise flex items-center gap-4 p-4"
      style={{ '--i': 4 } as CSSProperties}
      title={`${compact(direct)} of ${compact(all)} people left no clue where they came from`}
    >
      <ScoreRing value={all ? Math.round(((all - direct) / all) * 100) : 0} size={76} stroke={7} />
      <div className="min-w-0">
        <h3 className="text-[16px] font-semibold">Known by name</h3>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {hidden?.state === 'found' &&
            hidden.estimate &&
            key(
              'ai',
              `~${compact(hidden.estimate.likely)} from AI`,
              `About ${compact(hidden.estimate.likely)} of the others came from AI`,
              () => navigate({ view: 'ai' }),
            )}
          {key('links', 'Tracked links', 'Share tracked links, and the next ones are known', () =>
            navigate({ view: 'links' }),
          )}
          {canHelp &&
            key('eye', 'Count all', 'Ad blockers hide some visitors. Stop that.', () =>
              navigate({ view: 'settings', params: { tab: 'install' } }),
            )}
        </div>
      </div>
    </section>
  );
}

const WAITING_LOGOS = ['X (Twitter)', 'Reddit', 'LinkedIn', 'YouTube', 'Instagram', 'Google', 'ChatGPT', 'WhatsApp'];

function Waiting() {
  const { canEdit } = useApp();
  const { never, line } = useNobodyYet();
  return (
    <section className="card rise relative overflow-hidden px-6 py-16 text-center">
      <div className="relative">
        <div className="flex flex-wrap justify-center gap-2.5">
          {WAITING_LOGOS.map((n, i) => (
            <span key={n} className="animate-pulse" style={{ animationDelay: `${i * 0.18}s` }}>
              <LogoTile size={46}>
                <BrandIcon name={n} size={22} />
              </LogoTile>
            </span>
          ))}
        </div>
        <h3 className="mt-6 text-[20px] font-semibold tracking-[-0.02em]">
          Every link that sends you a visitor shows up here
        </h3>
        <p className="mx-auto mt-1.5 max-w-sm text-balance text-sm text-muted">
          {never && line.looked && !line.installed
            ? 'Any platform, any website. It needs one line on your site.'
            : 'Any platform, any website. Nothing to connect.'}
        </p>
        {never && canEdit && (
          <div className="mt-5 empty:hidden">
            <LineButton line={line} />
          </div>
        )}
      </div>
    </section>
  );
}

/** Where visits come from → where they land → how they end, as one moving picture. */
function River({ onPick, hue }: { onPick: (source: string) => void; hue: (source: string) => string }) {
  const { base, qs, site } = useApp();
  const flow = useData<FlowData>(`${base}/flow?${qs}`, 120_000);
  useInOrderReady(Boolean(flow.data || flow.error));
  const [wide, setWide] = useState(() => window.innerWidth >= 640);
  useEffect(() => {
    const f = () => setWide(window.innerWidth >= 640);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  // It keeps its place beside the hours while its answer is late, or they would jump aside when it comes.
  if (!flow.data && !flow.error) return <section className="card min-h-[384px]" aria-busy="true" />;
  if (!flow.data || !flow.data.visits || !flow.data.ends) return null;
  return (
    <section className="card rise min-w-0 overflow-hidden p-4 sm:p-5" style={{ '--i': 1 } as CSSProperties}>
      <h2 className="mb-4 text-[19px] font-semibold tracking-[-0.015em]">How visits end</h2>
      <FlowRiver
        data={flow.data}
        currency={site.currency}
        height={wide ? 280 : 300}
        icon={(s) => <DimIcon dim="source" value={s} size={16} />}
        onPickSource={onPick}
        hue={hue}
      />
    </section>
  );
}

/** The busiest days and hours, so you know when to post and when to be around. */
function WhenCard() {
  const { base, qs, site } = useApp();
  const r = useData<{ tz: string; cells: Array<{ d: number; h: number; visits: number; revenue: number }> }>(
    `${base}/rhythm?${qs}`,
    300_000,
  );
  useInOrderReady(Boolean(r.data || r.error));
  if (!r.data || !r.data.cells.length) return null;
  return (
    <section className="card rise min-w-0 p-4 sm:p-5" style={{ '--i': 2 } as CSSProperties}>
      <h2 className="mb-4 text-[19px] font-semibold tracking-[-0.015em]" title={`${r.data.tz.replace(/_/g, ' ')} time`}>
        When people come
      </h2>
      <Rhythm cells={r.data.cells} currency={site.currency} />
    </section>
  );
}
