import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { compact, countryName, duration, money, pct, prettyUrl, shortDate, timeAgo } from '../format';
import { Flag } from '../components/logos';
import { navigate, setParam, statsQuery } from '../router';
import { bucketLabel } from '../buckets';
import { Icon } from '../components/icons';
import { Lines } from '../components/Lines';
import { Sign } from '../components/Sign';
import { SourceLogo } from '../components/sources';
import { countMove } from '../dayline';
import { usePhone } from '../media';
import {
  Badge,
  Button,
  Confirm,
  CopyField,
  Drawer,
  Empty,
  Field,
  IconButton,
  Input,
  LiveDot,
  MiniBars,
  Modal,
  Select,
  Spinner,
  Status,
  Tabs,
  Textarea,
  Toggle,
  useCopy,
} from '../components/ui';

interface Suggestion {
  text: string;
  platform: { id: string; name: string; group: string } | null;
  alsoDetected: Array<{ id: string; name: string }>;
  placement: string;
  destination: string;
  matchedPage: string | null;
  utm: { source: string; medium: string; campaign: string; content: string; term: string };
  style: 'full' | 'short' | 'ref';
  fullUrl: string;
  label: string;
  tips: string[];
  warnings: string[];
  confidence: 'high' | 'medium' | 'low';
  alternatives: Array<{ label: string; content: string; fullUrl: string }>;
  sendsReferrer: 'yes' | 'sometimes' | 'no' | null;
}

interface LinkStats {
  clicks: number;
  uniques: number;
  previews: number;
  scans: number;
  sessions: number;
  engaged: number;
  conversions: number;
  revenue: number;
  lost: number;
  lost_pct: number;
  conversion_rate: number;
  revenue_per_click: number;
  live_clicks_30m: number;
  /** visits in the days these are held against; null when nobody was counting for all of them */
  before?: number | null;
  first_click: string | null;
  last_click: string | null;
}

interface Rule {
  country?: string[];
  device?: string[];
  url: string;
}
interface Variant {
  id: string;
  url: string;
  weight: number;
}

interface Link {
  id: string;
  code: string;
  url: string;
  platform: string;
  placement: string;
  label: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
  rules: Rule[];
  variants: Variant[];
  tags: string[];
  notes: string;
  created_at: number;
  archived_at: number | null;
  short_url: string;
  stats?: LinkStats;
}

interface LinkDetail {
  link: Link;
  stats: LinkStats;
  series: Array<{ bucket: string; clicks: number; sessions: number; revenue: number }>;
  live: { per_minute: number[] };
  countries: Array<{ name: string; clicks: number }>;
  devices: Array<{ name: string; clicks: number }>;
  referrers: Array<{ name: string; clicks: number }>;
  landing: Array<{ name: string; sessions: number; revenue: number }>;
  events: Array<{ name: string; count: number; sessions: number }>;
  behavior: {
    sessions: number;
    avg_pages: number;
    avg_time_s: number;
    bounce_rate: number;
    high_intent_pct: number;
    frustrated_pct: number;
    scroll: number;
  } | null;
  variants: Array<{ variant: string; clicks: number; sessions: number; revenue: number }>;
  previews: Array<{ name: string; count: number }>;
}

/** Press a place and its sentence is written: change the words, or keep them. */
const PLACES: Array<[name: string, text: string]> = [
  ['Reddit', 'reddit r/SaaS comment, link to pricing'],
  ['X', 'my post on X about the launch'],
  ['LinkedIn', 'LinkedIn post about the new year sale'],
  ['Product Hunt', 'Product Hunt launch'],
  ['YouTube', 'YouTube video "How I built it" description'],
  ['Instagram', 'instagram bio'],
  ['WhatsApp', 'WhatsApp group, free trial page'],
  ['Newsletter', 'newsletter issue 12, top banner'],
];

export default function Links() {
  const { route } = useApp();
  const open = route.params.link ?? null;
  return (
    <div className="space-y-3">
      <LinkMaker />
      <LinkList />
      {open && <LinkDrawer id={open} onClose={() => setParam('link', null)} />}
    </div>
  );
}

// the link maker

function LinkMaker() {
  const { base, canEdit, isDemo } = useApp();
  const phone = usePhone();
  const [text, setText] = useState('');
  const [s, setS] = useState<Suggestion | null>(null);
  const [alt, setAlt] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: Link; share: string } | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [placeholder, setPlaceholder] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const t = setInterval(() => setPlaceholder((p) => (p + 1) % PLACES.length), 3200);
    return () => clearInterval(t);
  }, []);

  // Suggest as you type (nothing is saved until "Create link").
  useEffect(() => {
    setMade(null);
    if (text.trim().length < 2) {
      setS(null);
      return;
    }
    const id = ++seq.current;
    const t = setTimeout(() => {
      send<Suggestion>('POST', `${base}/links/suggest`, { text })
        .then((r) => {
          if (id === seq.current) {
            setS(r);
            setAlt('');
          }
        })
        .catch(() => undefined);
    }, 220);
    return () => clearTimeout(t);
  }, [text, base]);

  const chosen = s && alt ? s.alternatives.find((a) => a.content === alt) : undefined;
  const url = chosen?.fullUrl ?? s?.fullUrl ?? '';

  const create = async () => {
    setBusy(true);
    const ok = await attempt(async () => {
      const r = await send<{ link: Link; share: string }>('POST', `${base}/links/quick`, {
        text,
        alternative: alt || undefined,
      });
      setMade(r);
      void navigator.clipboard?.writeText(r.share);
      window.dispatchEvent(new Event('rt:links-changed'));
    }, 'Link created and copied');
    setBusy(false);
    return ok;
  };

  return (
    <section className="card rise min-w-0 p-3 sm:p-4">
      <div className="flex min-h-9 items-center justify-between gap-2 px-1">
        <h2 className="card-h">Where will you share it?</h2>
        {canEdit && <IconButton icon="settings" label="Make one by hand" onClick={() => setAdvanced(true)} />}
      </div>
      <div className="relative mt-2">
        <Icon
          name="links"
          size={18}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"
        />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && s && canEdit && void create()}
          placeholder={PLACES[placeholder]![1]}
          className="rt-field h-12 w-full !rounded-2xl pl-11 pr-4 text-[17px]"
          aria-label="Describe where you will share the link"
          autoFocus={!phone}
        />
      </div>
      {!s && (
        <div className="mt-3 flex gap-1 sm:gap-1.5">
          {PLACES.map(([name, line]) => (
            <button
              key={name}
              type="button"
              onClick={() => setText(line)}
              title={name}
              aria-label={name}
              className="press grid h-11 min-w-0 max-w-[44px] flex-1 place-items-center rounded-[13px] bg-hover hover:bg-hover-strong"
            >
              <SourceLogo source={name} channel={name === 'Newsletter' ? 'email' : 'referral'} size={19} />
            </button>
          ))}
        </div>
      )}

      {s && (
        <div className="fade-in mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1fr_300px]">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {s.platform ? <Badge>{s.platform.name}</Badge> : <Badge>Any place</Badge>}
              {s.placement && <Badge>{s.placement}</Badge>}
              <Badge>→ {s.matchedPage ?? new URL(s.destination).pathname}</Badge>
              {s.utm.campaign && <Badge>campaign: {s.utm.campaign}</Badge>}
              <span className="text-muted">
                {s.confidence === 'high'
                  ? 'Sure about this'
                  : s.confidence === 'medium'
                    ? 'Probably right'
                    : 'Guessing: add more detail'}
              </span>
            </div>
            {s.alternatives.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-ink-2">Spot:</span>
                <Tabs
                  value={alt}
                  onChange={setAlt}
                  options={[['', 'Main'], ...s.alternatives.map((a) => [a.content, a.label] as [string, string])]}
                />
              </div>
            )}
            <CopyField
              value={url}
              label={
                s.style === 'short' ? 'Tagged link (the short link is created when you save)' : 'Your tracked link'
              }
            />
            {s.style === 'short' && (
              <p className="text-xs text-ink-2">
                Here a short link works best: it counts every click, even people who leave before the page loads, and
                makes a QR code.
              </p>
            )}
            {s.style === 'ref' && (
              <p className="text-xs text-ink-2">
                This community dislikes tracking tags, so the link uses a short ?ref= instead.
              </p>
            )}
            {s.warnings.map((w) => (
              <Status key={w} tone="warning">
                {w}
              </Status>
            ))}
            {made ? (
              <div className="rounded-xl bg-hover p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  <Icon name="check" size={16} className="text-up-good" /> Saved. Clicks show up here live.
                </div>
                <CopyField value={made.share} label="Share this" />
                <div className="mt-2 flex gap-2">
                  <Button size="sm" onClick={() => setParam('link', made.link.id)}>
                    Open stats
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setText('');
                      setMade(null);
                    }}
                  >
                    New link
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" loading={busy} disabled={!canEdit} onClick={() => void create()}>
                  Create link
                </Button>
                {!canEdit && (
                  <span className="text-xs text-muted">
                    {isDemo ? 'Saving is off in the demo.' : 'Ask a member to save links.'}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="rounded-xl bg-hover p-3 text-sm">
            <div className="mb-1.5 text-[15px] font-medium text-muted">Tips</div>
            {s.tips.length ? (
              <ul className="space-y-1.5 text-ink-2">
                {s.tips.slice(0, 4).map((t) => (
                  <li key={t} className="flex gap-2">
                    <span className="text-s1">•</span>
                    {t}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-2">
                Name the place (Reddit, newsletter, Instagram bio…) and the page to send people to.
              </p>
            )}
            {s.sendsReferrer === 'no' && (
              <p className="mt-2 text-xs text-ink-2">
                This place hides where clicks come from, so without this link the visits would look like "Direct".
              </p>
            )}
          </div>
        </div>
      )}
      {advanced && <LinkEditor onClose={() => setAdvanced(false)} initialUrl={url || undefined} />}
    </section>
  );
}

// list

function LinkList() {
  const { base, route, site } = useApp();
  const phone = usePhone();
  const [v, setV] = useState(0);
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [sort, setSort] = useState<'recent' | 'clicks' | 'revenue'>('recent');
  useEffect(() => {
    const on = () => setV((x) => x + 1);
    window.addEventListener('rt:links-changed', on);
    return () => window.removeEventListener('rt:links-changed', on);
  }, []);
  const list = useData<Link[]>(
    `${base}/links?${statsQuery({ ...route, filters: {} }, { archived: archived ? '1' : '0', compare: '1', v: String(v) })}`,
    15_000,
  );
  const rows = useMemo(() => {
    const all = (list.data ?? []).filter(
      (l) =>
        !q ||
        `${l.label} ${l.platform} ${l.placement} ${l.utm_campaign} ${l.code} ${l.tags.join(' ')}`
          .toLowerCase()
          .includes(q.toLowerCase()),
    );
    if (sort === 'clicks') return [...all].sort((a, b) => (b.stats?.clicks ?? 0) - (a.stats?.clicks ?? 0));
    if (sort === 'revenue') return [...all].sort((a, b) => (b.stats?.revenue ?? 0) - (a.stats?.revenue ?? 0));
    return all;
  }, [list.data, q, sort]);
  const [copied, copy] = useCopy();

  const many = q !== '' || (list.data?.length ?? 0) > 3;
  const most = Math.max(1, ...rows.map((l) => Math.max(l.stats?.sessions ?? 0, l.stats?.before ?? 0)));
  const signs = rows.some((l) => l.stats?.before !== null && l.stats?.before !== undefined);
  return (
    <section className="card rise min-w-0 p-3" style={{ '--i': 1 } as CSSProperties}>
      <div className="mb-1 flex min-h-10 flex-wrap items-center gap-2 px-2">
        <h2 className={`card-h mr-auto ${many ? 'max-sm:hidden' : ''}`}>Your links</h2>
        {many && (!phone || q !== '' || (list.data?.length ?? 0) > 12) && (
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search"
            aria-label="Search your links"
            className="h-10 w-40 max-sm:order-last max-sm:w-full"
          />
        )}
        {many && (
          <Tabs
            value={sort}
            onChange={setSort}
            options={[
              ['recent', 'New'],
              ['clicks', 'Clicks'],
              ['revenue', 'Money'],
            ]}
          />
        )}
        <button
          type="button"
          onClick={() => setArchived(!archived)}
          aria-pressed={archived}
          title={archived ? 'Show the ones in use' : 'Show the ones put away'}
          aria-label="Put away"
          className={`press grid h-10 w-10 place-items-center rounded-[11px] max-sm:ml-auto ${archived ? 'bg-hover-strong text-ink' : 'text-muted hover:bg-hover'}`}
        >
          <Icon name="history" size={17} />
        </button>
      </div>
      {!list.data ? (
        <div className="grid h-24 place-items-center text-ink-2">
          <Spinner />
        </div>
      ) : !rows.length ? (
        <Empty icon="links" title={q ? 'No links match' : archived ? 'Nothing put away' : 'No links yet'}>
          {!q && !archived && 'Say where you’ll post above. Its clicks, sign-ups and sales show here, live.'}
        </Empty>
      ) : (
        <Lines
          rows={rows}
          first={12}
          id={(l) => l.id}
          icon={(l) => <LinkLogo l={l} />}
          name={(l) => (
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">
                {l.label.includes(' · ') && <span className="max-sm:hidden">{l.label.split(' · ')[0]} · </span>}
                {l.label
                  .split(' · ')
                  .slice(l.label.includes(' · ') ? 1 : 0)
                  .join(' · ')}
              </span>
              {(l.stats?.live_clicks_30m ?? 0) > 0 && <LiveDot />}
            </span>
          )}
          note={(l) => (
            <span className="font-mono">
              {prettyUrl(l.short_url)}
              {l.variants.length > 1 && ' A/B'}
            </span>
          )}
          bar={(l) => ((l.stats?.sessions ?? 0) / most) * 100}
          was={(l) => (signs ? ((l.stats?.before ?? 0) / most) * 100 : undefined)}
          title={(l) =>
            `Made ${shortDate(l.created_at)}${l.stats?.live_clicks_30m ? `. ${l.stats.live_clicks_30m} clicks in the last 30 minutes` : ''}${unseen(l.stats) ? `. ${UNSEEN_CLICKS}` : ''}`
          }
          onOpen={(l) => setParam('link', l.id)}
          cols={[
            {
              key: 'clicks',
              head: 'Clicks',
              w: 54,
              phone: 0,
              get: (l) => (unseen(l.stats) ? <span className="text-faint">–</span> : compact(l.stats?.clicks ?? 0)),
            },
            {
              key: 'visits',
              head: 'Visits',
              w: 54,
              phone: 46,
              strong: true,
              get: (l) => compact(l.stats?.sessions ?? 0),
            },
            ...(signs
              ? [
                  {
                    key: 'sign',
                    w: 66,
                    phone: 58,
                    get: (l: Link) => (
                      <Sign
                        small
                        now={l.stats?.sessions ?? 0}
                        before={l.stats?.before}
                        sure={countMove(l.stats?.sessions ?? 0, l.stats?.before ?? 0) !== 'same'}
                      />
                    ),
                  },
                ]
              : []),
            {
              key: 'did',
              head: 'Acted',
              w: 56,
              phone: 0,
              get: (l) =>
                l.stats?.conversions ? `${l.stats.conversion_rate}%` : <span className="text-faint">—</span>,
              title: () => 'Visits that became a sale or a goal',
            },
            {
              key: 'money',
              head: 'Money',
              w: 62,
              phone: 0,
              get: (l) =>
                l.stats?.revenue ? (
                  money(l.stats.revenue, site.currency, { compact: true })
                ) : (
                  <span className="text-faint">—</span>
                ),
            },
          ]}
          side={(l) => (
            <IconButton
              icon={copied === l.id ? 'check' : 'copy'}
              label={copied === l.id ? 'Copied' : 'Copy the link'}
              onClick={() => copy(l.short_url, l.id)}
              className="!h-11 !w-11"
            />
          )}
        />
      )}
    </section>
  );
}

/** The logo of the place a link was made for. */
function LinkLogo({ l }: { l: Pick<Link, 'label' | 'platform' | 'utm_medium'> }) {
  return (
    <SourceLogo
      source={l.label.split(' · ')[0]!}
      channel={
        l.platform === 'newsletter' || l.utm_medium === 'email' ? 'email' : l.platform === 'qr' ? 'offline' : 'referral'
      }
      size={19}
    />
  );
}

// detail

function LinkDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, route, site, canEdit, isAdmin, me } = useApp();
  const [v, setV] = useState(0);
  const d = useData<LinkDetail>(
    `${base}/links/${id}?${statsQuery({ ...route, filters: {} }, { v: String(v) })}`,
    10_000,
  );
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const [qr, setQr] = useState(false);
  const data = d.data;
  const l = data?.link;
  const st = data?.stats;
  const changed = () => {
    setV((x) => x + 1);
    window.dispatchEvent(new Event('rt:links-changed'));
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width={720}
      title={l ? <span className="block truncate">{l.label}</span> : 'Link'}
      right={
        l && canEdit ? (
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" icon="edit" onClick={() => setEdit(true)}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void attempt(
                  () => send('PATCH', `${base}/links/${l.id}`, { archived: !l.archived_at }),
                  l.archived_at ? 'Restored' : 'Archived',
                ).then(changed)
              }
            >
              {l.archived_at ? 'Restore' : 'Archive'}
            </Button>
          </div>
        ) : undefined
      }
    >
      {!data || !l || !st ? (
        d.error ? (
          <Empty title="Link not found">{d.error}</Empty>
        ) : (
          <div className="grid h-40 place-items-center">
            <Spinner />
          </div>
        )
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
            <div className="min-w-0 space-y-2">
              <CopyField value={l.short_url} label="Short link" />
              <div className="truncate text-xs text-ink-2">
                Goes to{' '}
                <a href={l.url} target="_blank" rel="noreferrer" className="text-s1 hover:underline">
                  {prettyUrl(l.url)}
                </a>
              </div>
              <div className="flex flex-wrap gap-1">
                {l.platform && <Badge>{l.platform}</Badge>}
                {l.placement && <Badge>{l.placement}</Badge>}
                {l.utm_campaign && <Badge>campaign: {l.utm_campaign}</Badge>}
                {l.tags.map((t) => (
                  <Badge key={t}>#{t}</Badge>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setQr(true)}
              className="rounded-xl bg-hover bg-white p-1.5 hover:shadow"
              title="QR code"
            >
              <img src={`${base}/links/${l.id}/qr.svg?size=160`} alt="QR code" width={96} height={96} />
            </button>
          </div>

          <div className="rounded-xl bg-hover p-3">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="flex items-center gap-2 font-semibold">
                <LiveDot on={st.live_clicks_30m > 0} /> Last 30 minutes
              </span>
              <span className="tnum text-ink-2">
                <b className="text-ink">{st.live_clicks_30m}</b> clicks
              </span>
            </div>
            <MiniBars
              values={data.live.per_minute}
              labels={data.live.per_minute.map((_, i) => `${29 - i} min ago`)}
              format={(n) => `${n} clicks`}
              height={48}
            />
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">From click to money</h3>
            <ClickFunnel st={st} currency={site.currency} />
            {st.lost > 0 && (
              <p className="mt-2 text-xs text-ink-2">
                {compact(st.lost)} clicks ({st.lost_pct}%) never loaded your page: slow page, ad blockers, or people who
                changed their mind.{' '}
                {st.previews
                  ? `${compact(st.previews)} link previews by apps (Slack, X, WhatsApp) were not counted.`
                  : ''}
              </p>
            )}
          </div>

          {data.series.some((p) => p.clicks || p.sessions) && (
            <div>
              <h3 className="mb-2 text-sm font-semibold">Clicks over time</h3>
              <MiniBars
                values={data.series.map((p) => p.clicks)}
                labels={data.series.map((p) => bucketLabel(p.bucket, p.bucket.includes(' ') ? 'hour' : 'day', true))}
                format={(n) => `${n} clicks`}
                height={64}
              />
            </div>
          )}

          {data.variants.length > 1 && <Variants rows={data.variants} variants={l.variants} currency={site.currency} />}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <MiniTable
              title="Countries"
              rows={data.countries.map((c) => [
                <span key={c.name} className="inline-flex items-center gap-1.5">
                  <Flag code={c.name} size={15} /> {countryName(c.name)}
                </span>,
                compact(c.clicks),
              ])}
            />
            <MiniTable title="Devices" rows={data.devices.map((c) => [c.name, compact(c.clicks)])} />
            <MiniTable title="Clicked from" rows={data.referrers.map((c) => [c.name, compact(c.clicks)])} />
            <MiniTable
              title="Landed on"
              rows={data.landing.map((c) => [
                c.name,
                `${compact(c.sessions)}${c.revenue ? ` · ${money(c.revenue, site.currency, { compact: true })}` : ''}`,
              ])}
            />
            <MiniTable
              title="What they did"
              rows={data.events.map((c) => [c.name, `${compact(c.sessions)} visits`])}
              empty="No events yet"
            />
            {data.behavior && data.behavior.sessions > 0 && (
              <MiniTable
                title="How they behaved"
                rows={[
                  ['Pages per visit', String(data.behavior.avg_pages)],
                  ['Time on site', duration(data.behavior.avg_time_s)],
                  ['Bounced', `${data.behavior.bounce_rate}%`],
                  ['Showed buying intent', `${data.behavior.high_intent_pct}%`],
                  ['Got frustrated', `${data.behavior.frustrated_pct}%`],
                ]}
              />
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-4">
            <Button
              size="sm"
              icon="visitors"
              onClick={() => navigate({ view: 'visitors', filters: { link_id: l.id } })}
            >
              See these visitors
            </Button>
            <Button
              size="sm"
              icon="overview"
              onClick={() => navigate({ view: 'overview', filters: { link_id: l.id } })}
            >
              Filter dashboard
            </Button>
            {isAdmin && me?.user && (
              <Button
                size="sm"
                icon="alerts"
                onClick={() =>
                  void attempt(
                    () =>
                      send('POST', `${base}/alerts`, {
                        kind: 'link_clicks',
                        name: `Clicks: ${l.label}`.slice(0, 80),
                        config: { linkId: l.id },
                        channels: [{ type: 'email', to: [me.user!.email] }],
                      }),
                    'You will get an email at 1, 10, 100 and 1000 clicks',
                  )
                }
              >
                Email me on milestones
              </Button>
            )}
            {isAdmin && (
              <Button size="sm" variant="danger" icon="trash" className="ml-auto" onClick={() => setDel(true)}>
                Delete
              </Button>
            )}
          </div>
          <p className="text-xs text-muted">
            Created {shortDate(l.created_at)} · first click {st.first_click ? timeAgo(st.first_click) : 'not yet'} ·{' '}
            {compact(st.uniques)} unique clickers · {compact(st.scans)} QR scans
          </p>
        </div>
      )}
      {edit && l && <LinkEditor link={l} onClose={() => setEdit(false)} onSaved={changed} />}
      {qr && l && <QrModal link={l} onClose={() => setQr(false)} />}
      <Confirm
        open={del}
        onClose={() => setDel(false)}
        title="Delete this link?"
        onConfirm={async () => {
          if (l && (await attempt(() => send('DELETE', `${base}/links/${l.id}`), 'Link deleted'))) {
            window.dispatchEvent(new Event('rt:links-changed'));
            onClose();
          }
        }}
      >
        The short link stops working. Visits it already brought stay in your reports. Archive instead to keep the link
        working but hide it.
      </Confirm>
    </Drawer>
  );
}

/**
 * Visits but no click: the link was posted as its full address, which goes straight to the owner's site and
 * never passes us. The clicks happened and we couldn't count them, so they show as "–", never as 0.
 */
const unseen = (st?: LinkStats | null) => Boolean(st && !st.clicks && st.sessions);
const UNSEEN_CLICKS =
  'Posted as the full address: it goes straight to your site, so we count the visits, not the clicks.';

function ClickFunnel({ st, currency }: { st: LinkStats; currency: string }) {
  const steps: Array<[string, number, string?]> = [
    ...(unseen(st) ? [] : ([['Clicks', st.clicks]] as Array<[string, number, string?]>)),
    ['Visits', st.sessions, st.clicks ? `${pct(st.sessions, st.clicks)}% of clicks` : undefined],
    ['Engaged', st.engaged, st.sessions ? `${pct(st.engaged, st.sessions)}% of visits` : undefined],
    ['Converted', st.conversions, st.sessions ? `${st.conversion_rate}% of visits` : undefined],
  ];
  const max = Math.max(st.clicks, st.sessions, 1);
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {unseen(st) && <p className="col-span-full text-[15px] text-muted">{UNSEEN_CLICKS}</p>}
      {steps.map(([name, n, sub]) => (
        <div key={name} className="rounded-xl bg-hover p-3">
          <div className="text-xs text-ink-2">{name}</div>
          <div className="tnum text-xl font-semibold">{compact(n)}</div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-s1-wash">
            <div className="h-full rounded-full bg-bar" style={{ width: `${(n / max) * 100}%` }} />
          </div>
          <div className="mt-1 h-4 truncate text-[15px] text-muted" title={sub}>
            {sub ?? ''}
          </div>
        </div>
      ))}
      <div className="rounded-xl bg-hover p-3">
        <div className="text-xs text-ink-2">Revenue</div>
        <div className="tnum text-xl font-semibold">{money(st.revenue, currency, { compact: true })}</div>
        <div className="mt-[22px] truncate text-[15px] text-muted">
          {st.revenue_per_click && !unseen(st) ? `${money(st.revenue_per_click, currency)} per click` : ''}
        </div>
      </div>
    </div>
  );
}

function Variants({
  rows,
  variants,
  currency,
}: {
  rows: LinkDetail['variants'];
  variants: Variant[];
  currency: string;
}) {
  const best = [...rows].sort((a, b) => b.revenue / Math.max(b.clicks, 1) - a.revenue / Math.max(a.clicks, 1))[0];
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">A/B test</h3>
      <table className="tbl">
        <thead>
          <tr>
            <th>Version</th>
            <th className="text-right">Clicks</th>
            <th className="text-right">Visits</th>
            <th className="text-right">Revenue</th>
            <th className="text-right">Per click</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const url = variants.find((x) => x.id === r.variant)?.url ?? '';
            return (
              <tr key={r.variant}>
                <td className="max-w-[260px]">
                  <div className="flex items-center gap-2">
                    <b className="uppercase">{r.variant}</b>
                    {best?.variant === r.variant && r.revenue > 0 && <Status tone="good">Leading</Status>}
                  </div>
                  <div className="truncate text-[15px] text-muted">{prettyUrl(url)}</div>
                </td>
                <td className="tnum text-right">{compact(r.clicks)}</td>
                <td className="tnum text-right">{compact(r.sessions)}</td>
                <td className="tnum text-right">{money(r.revenue, currency, { compact: true })}</td>
                <td className="tnum text-right">{money(r.clicks ? r.revenue / r.clicks : 0, currency)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-1.5 text-xs text-muted">
        Versions are compared by money per click, not just clicks. Wait for at least ~100 clicks each before deciding.
      </p>
    </div>
  );
}

function MiniTable({
  title,
  rows,
  empty = '—',
}: {
  title: string;
  rows: Array<[ReactNode, ReactNode]>;
  empty?: string;
}) {
  return (
    <div>
      <h4 className="mb-1.5 text-[15px] font-medium text-muted">{title}</h4>
      {rows.length ? (
        <ul className="space-y-1 text-sm">
          {rows.slice(0, 6).map(([a, b], i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="truncate">{a}</span>
              <span className="tnum shrink-0 text-ink-2">{b}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{empty}</p>
      )}
    </div>
  );
}

function QrModal({ link, onClose }: { link: Link; onClose: () => void }) {
  const { base } = useApp();
  const [color, setColor] = useState('#0b0b0b');
  const src = `${base}/links/${link.id}/qr.svg?size=600&color=${encodeURIComponent(color)}`;
  return (
    <Modal open onClose={onClose} title="QR code" width={420}>
      <div className="grid place-items-center rounded-xl bg-white p-4">
        <img src={src} alt="QR code" width={260} height={260} />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-ink-2">
          Color{' '}
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className="h-7 w-10 cursor-pointer rounded bg-hover"
          />
        </label>
        <a
          href={`${src}&download=1`}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-s1 px-3.5 text-sm font-medium text-on-s1"
        >
          <Icon name="download" size={16} /> Download SVG
        </a>
      </div>
      <p className="mt-2 text-xs text-muted">Scans are counted separately from clicks. SVG prints sharp at any size.</p>
    </Modal>
  );
}

// create / edit (advanced)

const DEVICES = ['ios', 'android', 'mobile', 'desktop', 'tablet'];

function LinkEditor({
  link,
  initialUrl,
  onClose,
  onSaved,
}: {
  link?: Link;
  initialUrl?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { base, site } = useApp();
  const pages = useData<{ base: string; pages: string[] }>(`${base}/links/pages`);
  const [url, setUrl] = useState(link?.url ?? initialUrl ?? `https://${site.domain}/`);
  const [label, setLabel] = useState(link?.label ?? '');
  const [code, setCode] = useState(link?.code ?? '');
  const [tags, setTags] = useState(link?.tags.join(', ') ?? '');
  const [notes, setNotes] = useState(link?.notes ?? '');
  const [rules, setRules] = useState<Rule[]>(link?.rules ?? []);
  const [ab, setAb] = useState(Boolean(link && link.variants.length > 1));
  const [variants, setVariants] = useState<Variant[]>(
    link?.variants.length
      ? link.variants
      : [
          { id: 'a', url: link?.url ?? '', weight: 50 },
          { id: 'b', url: '', weight: 50 },
        ],
  );
  const [utm, setUtm] = useState(() => {
    try {
      const q = new URL(link?.url ?? initialUrl ?? '').searchParams;
      return {
        source: q.get('utm_source') ?? '',
        medium: q.get('utm_medium') ?? '',
        campaign: q.get('utm_campaign') ?? '',
        content: q.get('utm_content') ?? '',
      };
    } catch {
      return { source: '', medium: '', campaign: '', content: '' };
    }
  });
  const [busy, setBusy] = useState(false);

  const finalUrl = (() => {
    try {
      const u = new URL(url);
      for (const [k, v] of Object.entries(utm)) {
        if (v) u.searchParams.set(`utm_${k}`, v);
        else u.searchParams.delete(`utm_${k}`);
      }
      return u.toString();
    } catch {
      return url;
    }
  })();

  const save = async () => {
    setBusy(true);
    const body = {
      url: finalUrl,
      label: label || undefined,
      code: code && code !== link?.code ? code : undefined,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      notes,
      rules: rules.filter((r) => r.url),
      variants: ab ? variants.filter((x) => x.url) : [],
    };
    const ok = await attempt(
      async () => {
        if (link) await send('PATCH', `${base}/links/${link.id}`, body);
        else {
          const r = await send<{ link: Link }>('POST', `${base}/links`, body);
          setParam('link', r.link.id);
        }
        window.dispatchEvent(new Event('rt:links-changed'));
      },
      link ? 'Link saved' : 'Link created',
    );
    setBusy(false);
    if (ok) {
      onSaved?.();
      onClose();
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={link ? 'Edit link' : 'New link'}
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {link ? 'Save' : 'Create link'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Destination">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            list="rt-pages"
            placeholder="https://example.com/pricing"
          />
          <datalist id="rt-pages">
            {(pages.data?.pages ?? []).map((p) => (
              <option key={p} value={`${pages.data!.base}${p}`} />
            ))}
          </datalist>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          {(['source', 'medium', 'campaign', 'content'] as const).map((k) => (
            <Field key={k} label={`utm_${k}`}>
              <Input
                value={utm[k]}
                onChange={(e) => setUtm({ ...utm, [k]: e.target.value })}
                className="font-mono text-xs"
              />
            </Field>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Name (only you see it)">
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Reddit r/SaaS launch comment"
            />
          </Field>
          <Field label="Short name" hint={`${prettyUrl(link?.short_url.replace(/[^/]+$/, '') ?? '')}${code || 'auto'}`}>
            <Input value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} placeholder="launch" />
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated">
          <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="launch, organic" />
        </Field>

        <div className="rounded-xl bg-hover p-3">
          <Toggle checked={ab} onChange={setAb} label={<span className="font-medium">A/B test destinations</span>} />
          {ab && (
            <div className="mt-3 space-y-2">
              {variants.map((x, i) => (
                <div key={x.id} className="flex items-center gap-2">
                  <b className="w-4 uppercase">{x.id}</b>
                  <Input
                    value={x.url}
                    onChange={(e) => setVariants(variants.map((y, j) => (j === i ? { ...y, url: e.target.value } : y)))}
                    placeholder="https://…"
                  />
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={x.weight}
                    onChange={(e) =>
                      setVariants(variants.map((y, j) => (j === i ? { ...y, weight: Number(e.target.value) } : y)))
                    }
                    className="w-20"
                  />
                  <span className="text-xs text-muted">%</span>
                </div>
              ))}
              {variants.length < 5 && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="plus"
                  onClick={() =>
                    setVariants([...variants, { id: String.fromCharCode(97 + variants.length), url: '', weight: 0 }])
                  }
                >
                  Add version
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="rounded-xl bg-hover p-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Send some people elsewhere</span>
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              onClick={() => setRules([...rules, { device: ['ios'], url: '' }])}
            >
              Add rule
            </Button>
          </div>
          <p className="text-xs text-muted">E.g. iPhone → App Store, India → /in pricing.</p>
          {rules.map((r, i) => (
            <div key={i} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[130px_1fr_1fr_auto]">
              <Select
                value={r.country ? 'country' : 'device'}
                onChange={(e) =>
                  setRules(
                    rules.map((x, j) =>
                      j === i
                        ? e.target.value === 'country'
                          ? { country: [], url: x.url }
                          : { device: ['ios'], url: x.url }
                        : x,
                    ),
                  )
                }
              >
                <option value="device">Device is</option>
                <option value="country">Country is</option>
              </Select>
              {r.country ? (
                <Input
                  value={r.country.join(', ')}
                  onChange={(e) =>
                    setRules(
                      rules.map((x, j) =>
                        j === i
                          ? {
                              ...x,
                              country: e.target.value
                                .toUpperCase()
                                .split(/[\s,]+/)
                                .filter(Boolean),
                            }
                          : x,
                      ),
                    )
                  }
                  placeholder="IN, US"
                />
              ) : (
                <Select
                  value={r.device?.[0] ?? 'ios'}
                  onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, device: [e.target.value] } : x)))}
                >
                  {DEVICES.map((d) => (
                    <option key={d} value={d}>
                      {d === 'ios' ? 'iPhone / iPad' : d[0]!.toUpperCase() + d.slice(1)}
                    </option>
                  ))}
                </Select>
              )}
              <Input
                value={r.url}
                onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
                placeholder="https://apps.apple.com/…"
              />
              <button
                type="button"
                className="text-muted hover:text-down-bad"
                onClick={() => setRules(rules.filter((_, j) => j !== i))}
                aria-label="Remove rule"
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          ))}
        </div>
        <Field label="Notes">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <p className="break-all text-xs text-muted">Final link: {finalUrl}</p>
      </div>
    </Modal>
  );
}
