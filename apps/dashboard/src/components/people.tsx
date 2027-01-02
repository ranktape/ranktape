import { didWords } from '@ranktape/shared/src/did';
import { useState, type ReactNode } from 'react';
import { attempt, send, useData, type Overview, type Row } from '../api';
import { useApp } from '../context';
import {
  clock,
  compact,
  countryName,
  dateTime,
  deviceLabel,
  duration,
  money,
  parseTime,
  plural,
  shortDate,
  timeAgo,
  titleCase,
} from '../format';
import { navigate, setParams, statsQuery } from '../router';
import { rowLabel } from './Breakdown';
import { PERIOD_LABELS } from './controls';
import { DimIcon, Flag, LogoTile, VisitorBadge } from './logos';
import { Icon } from './icons';
import { RowBar } from './kit';
import { closePeople, openPerson, openVisit } from './open';
import { PostTitle, Sure, type PostInfo } from './posts';
import { WatchVisit } from './recordings';
import { SourceLogo } from './sources';
import { Button, closePanels, Confirm, Drawer, Empty, Spinner } from './ui';
import { evidence } from './verdict';
import {
  ADS,
  BuyerBadge,
  customerWords,
  isDirect,
  noTrailStory,
  paidWords,
  PaymentLine,
  PersonLine,
  placeOf,
  storyOf,
  unlinked,
  type Payment,
  type Step,
  type Visit,
} from './visit';
import { shortKey, useWho } from '../who';

/**
 * Who is behind anything on the dashboard, without going looking. Press a country, a source, a page or a face
 * and this panel opens at the side: the people, each with their visit told in one sentence ("Found you on
 * Google, looked at 3 pages for 2m 10s, then did “signup”"), and any one of them start to finish, with how
 * they found you and what they did step by step. One of anything opens straight away.
 */

interface Profile {
  visitor: {
    name: string;
    hue: number;
    visitorIds: string[];
    /** their user fingerprint, when the site signed them in */
    userId: string | null;
    /** who they are, locked with the owner's key: opened in this browser */
    box: string;
    roles: string[];
    customer: boolean;
    first_seen: string;
    last_seen: string;
    sessions: number;
    pageviews: number;
    revenue: number;
    orders: number;
    first_channel: string;
    first_source: string;
    last_channel: string;
    last_source: string;
    countries: string[];
    devices: string[];
  };
  sessions: Visit[];
}

// one visit, start to finish

/** One visit. `seed` is the row it was opened from: shown at once, while the steps load. */
function VisitPanel({ token, live, seed }: { token?: string; live?: string; seed?: Visit }) {
  const { base } = useApp();
  const [id, at] = (token ?? '').split('~');
  const url = live
    ? `${base}/live/visit/${encodeURIComponent(live)}`
    : `${base}/sessions/${encodeURIComponent(id ?? '')}${at ? `?at=${at}` : ''}`;
  // Someone on the site now: the visit grows while they browse.
  const d = useData<{ session: Visit; timeline: Step[]; now?: string }>(url, live ? 5000 : undefined);
  const s = d.data?.session ?? seed;
  if (!s)
    return d.error ? (
      <Empty title={live ? 'Not on the site any more' : 'Visit not found'}>{d.error}</Empty>
    ) : (
      <Loading />
    );
  return <VisitBody s={s} steps={d.data?.timeline ?? null} now={d.data?.now} />;
}

function VisitBody({ s, steps, now }: { s: Visit; steps: Step[] | null; now?: string }) {
  const { site } = useApp();
  const facts = evidence(s).filter((e) => e.key !== 'did');
  return (
    <div className="space-y-7">
      <header className="flex items-center gap-4">
        <VisitorBadge source={s.source} country={s.country} size={56} paid={s.revenue > 0} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[22px] font-semibold tracking-[-0.02em]">{titleCase(s.name)}</h2>
          <div className="mt-0.5 truncate text-[16px] text-ink-2">{placeOf(s, true)}</div>
          <div className="truncate text-[15px] text-muted">
            {[deviceLabel(s.device), s.os, s.browser].filter(Boolean).join(' · ')}
          </div>
        </div>
      </header>

      <section>
        <p className="text-[20px] font-semibold leading-[1.35] tracking-[-0.015em]">{storyOf(s, site.currency, now)}</p>
        <p className="mt-2 text-[15px] leading-relaxed text-muted">
          {dateTime(s.started)} ({timeAgo(s.started)})
          {facts.map((f) => (
            <span key={f.key} className={f.bad ? 'text-[var(--critical)]' : ''}>
              {' · '}
              {f.text}
            </span>
          ))}
        </p>
      </section>

      <WatchVisit session={s.session_id} />
      <FoundYou s={s} />
      {steps ? <Steps steps={steps} currency={site.currency} /> : <Loading />}
      <OtherVisits s={s} />
    </div>
  );
}

/** How they found the site, in words: never just "Direct". */
function FoundYou({ s }: { s: Visit }) {
  const { base } = useApp();
  const src = s.source || 'Direct';
  const direct = isDirect(s);
  const post = useData<{ post: PostInfo | null }>(
    direct || !s.session_id ? null : `${base}/visit-post?session=${encodeURIComponent(s.session_id)}`,
  ).data?.post;
  // The page that sent them, worth opening for a site or a post (not for Google's or ChatGPT's front door,
  // nor an app's id).
  const opens = !direct && s.via !== 'app' && !['organic_search', 'ai_search', 'paid_search'].includes(s.channel);
  const page =
    s.referrer_host && opens
      ? `${s.referrer_host}${s.referrer_path && s.referrer_path !== '/' ? s.referrer_path : ''}`
      : '';
  const site_ = (s.referrer_host ?? '').replace(/^www\./, '');
  const social = s.channel === 'organic_social' || s.channel === 'paid_social';
  const trail = direct ? noTrailStory(s) : null;
  const title = trail
    ? trail.title
    : s.link_id
      ? 'One of your own links'
      : s.channel === 'ai_search'
        ? `Asked ${s.ai_engine || src}, and it sent them to you`
        : s.channel === 'organic_search' && s.via !== 'in_app'
          ? `Searched on ${src}`
          : ADS.has(s.channel)
            ? `Your ad on ${src}`
            : s.via === 'in_app'
              ? `Opened inside the ${src.replace(/ app$/, '')} app`
              : s.channel === 'email'
                ? src && src !== 'Direct' && src.toLowerCase() !== 'email'
                  ? `An email (${src})`
                  : 'An email'
                : social || !site_ || s.via === 'app'
                  ? `From ${src}`
                  : `A link on ${site_}`;
  const lines: ReactNode[] = [...(trail?.lines ?? [])];
  if (s.utm_term)
    lines.push(
      <>
        Searched “<b className="font-semibold text-ink">{s.utm_term}</b>”
      </>,
    );
  else if (s.channel === 'organic_search')
    lines.push(
      s.via === 'in_app'
        ? 'From its search results or its feed: the app doesn’t say which.'
        : `${src} keeps the words they searched private.`,
    );
  if (s.utm_campaign)
    lines.push(
      <>
        Campaign <b className="font-semibold text-ink">{s.utm_campaign}</b>
      </>,
    );
  // The exact post, when found, says more than the address it came from.
  const showPage = page && !post;
  return (
    <section>
      <h3 className="mb-2.5 text-[15px] text-muted">How they found you</h3>
      <div className="flex items-start gap-3">
        <LogoTile size={42}>
          <SourceLogo source={src} host={s.referrer_host ?? ''} channel={s.channel} size={21} />
        </LogoTile>
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="text-[17px] font-semibold leading-snug">{title}</div>
          {lines.map((l, i) => (
            <div key={i} className="mt-0.5 text-[15px] text-muted">
              {l}
            </div>
          ))}
          {showPage && (
            <a
              href={`https://${page}`}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-1.5 inline-flex max-w-full items-center gap-1.5 text-[16px] font-medium text-ink hover:underline"
            >
              <span className="truncate">{page}</span>
              <Icon name="external" size={14} className="shrink-0 text-muted" />
            </a>
          )}
          {post && (
            <div className="mt-2 flex min-w-0 items-start gap-2 text-[16px]">
              <span className="min-w-0 flex-1">
                <PostTitle post={post} />
              </span>
              <Sure value={post.confidence} why={post.why} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const STEP_ICON: Record<Step['kind'], { icon: string; bad?: boolean }> = {
  page: { icon: 'eye' },
  event: { icon: 'bolt' },
  revenue: { icon: 'money' },
  identify: { icon: 'key' },
  rage: { icon: 'bolt', bad: true },
  dead: { icon: 'x', bad: true },
  hesitate: { icon: 'pause' },
  copy: { icon: 'copy' },
  error: { icon: 'info', bad: true },
  exit: { icon: 'logout' },
};

const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

function stepWords(t: Step, currency: string): ReactNode {
  if (t.kind === 'page')
    return t.label === '/' ? (
      <>
        Home page <span className="font-mono text-[15px] text-muted">/</span>
      </>
    ) : (
      <span className="font-mono text-[15px]">{t.label}</span>
    );
  if (t.kind === 'revenue')
    return (
      <b className="font-semibold">Paid {t.value ? money(t.value, String(t.detail?.currency ?? currency)) : ''}</b>
    );
  if (t.kind === 'event')
    return t.label.startsWith('left to ')
      ? `Left for ${t.label.slice(8).replace(/^https?:\/\//, '')}`
      : capital(didWords(t.label));
  if (t.kind === 'hesitate' && t.value) return `${t.label[0]!.toUpperCase()}${t.label.slice(1)} (${t.value}s)`;
  return capital(t.label);
}

/** What they did, step by step, with the time on each page. */
function Steps({ steps, currency }: { steps: Step[]; currency: string }) {
  if (!steps.length) return null;
  return (
    <section>
      <h3 className="mb-3 text-[15px] text-muted">What they did, step by step</h3>
      <ol className="relative ml-2 border-l border-line pl-5">
        {steps.map((t, i) => {
          const k = STEP_ICON[t.kind];
          return (
            <li key={i} className="relative pb-3.5 last:pb-0">
              <span
                className={`absolute -left-[31px] top-0.5 grid h-5 w-5 place-items-center rounded-full bg-page ${k.bad ? 'text-[var(--critical)]' : 'text-ink-2'}`}
              >
                <Icon name={k.icon} size={11} strokeWidth={2.2} />
              </span>
              <div className="flex items-baseline justify-between gap-3">
                <div className={`min-w-0 break-words text-[16px] ${k.bad ? 'text-[var(--critical)]' : ''}`}>
                  {stepWords(t, currency)}
                </div>
                <span className="tnum shrink-0 text-[15px] text-muted">{clock(t.at).slice(0, 5)}</span>
              </div>
              {t.kind === 'page' && t.value !== undefined && (
                <div className="text-[15px] text-muted">
                  {t.value ? `${duration(t.value)} looking` : 'Left within a second'}
                  {t.detail?.scroll ? ` · scrolled ${t.detail.scroll}%` : ''}
                  {t.detail?.load_ms ? ` · opened in ${(Number(t.detail.load_ms) / 1000).toFixed(1)}s` : ''}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Their other visits, so it's clear at once whether this is someone new or someone coming back. */
function OtherVisits({ s }: { s: Visit }) {
  const { base, site } = useApp();
  const id = s.user_id ? `user:${s.user_id}` : s.visitor_id;
  const d = useData<Profile>(id ? `${base}/visitors/${encodeURIComponent(id)}` : null);
  if (!d.data && !d.error) return null;
  const others = (d.data?.sessions ?? []).filter((x) => x.session_id !== s.session_id);
  const v = d.data?.visitor;
  return (
    <section>
      <h3 className="mb-2 text-[15px] text-muted">Their visits</h3>
      {!v || !others.length ? (
        <p className="text-[16px] text-ink-2">The only visit we can link to them.</p>
      ) : (
        <>
          <p className="text-[16px] text-ink-2">
            {plural(v.sessions, 'visit')} in all · first came {shortDate(parseTime(v.first_seen))} from{' '}
            {v.first_source || 'Direct'}
            {v.revenue > 0 ? ` · paid ${money(v.revenue, site.currency)}` : ''}
          </p>
          <ul className="mt-2 space-y-0.5">
            {others.slice(0, 6).map((x) => (
              <li key={x.session_id}>
                <button
                  type="button"
                  onClick={() => openVisit(x)}
                  className="press block w-full rounded-xl px-2 py-2 text-left hover:bg-hover"
                >
                  <span className="block text-[15px] text-muted">{dateTime(x.started)}</span>
                  <span className="line-clamp-2 block text-[16px] leading-snug">{storyOf(x, site.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {v && (
        <button
          type="button"
          onClick={() => openPerson(id)}
          className="press mt-2 inline-flex h-9 items-center gap-1.5 text-[16px] font-medium hover:underline"
        >
          Everything about this person
          <Icon name="arrowRight" size={14} />
        </button>
      )}
    </section>
  );
}

// one person, every visit

/** Where the owner's key is made, or added on another device. */
const toKey = () => navigate({ view: 'settings', params: { tab: 'recordings' } });

function SignedIn({ userKey, box, roles }: { userKey: string; box: string; roles: string[] }) {
  const { site } = useApp();
  const who = useWho(site.id, userKey, box);
  const role = roles.length ? roles.join(', ') : '';
  if (who.state === 'open')
    return (
      <>
        <dt className="text-muted">Signed in as</dt>
        <dd className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate">{who.id}</span>
          <Icon name="lock" size={14} className="shrink-0 text-muted" aria-label="Opened with your key" />
        </dd>
        {Object.entries(who.traits).map(([k, val]) => (
          <div key={k} className="contents">
            <dt className="truncate text-muted">{k}</dt>
            <dd className="min-w-0 truncate">{String(val)}</dd>
          </div>
        ))}
      </>
    );
  return (
    <>
      <dt className="text-muted">Signed in</dt>
      <dd className="min-w-0">
        <span className="inline-flex items-center gap-1.5">
          <Icon name="lock" size={14} className="text-muted" />
          User {shortKey(userKey)}
          {role && <span className="text-muted">· {role}</span>}
        </span>
        {who.state !== 'opening' && (
          <button
            type="button"
            onClick={toKey}
            className="press block text-left text-[15px] text-muted hover:text-ink hover:underline"
          >
            {who.state === 'locked' ? 'Add your key on this device to see who' : 'Make your key to see who signs in'}
          </button>
        )}
      </dd>
    </>
  );
}

function PersonPanel({ id }: { id: string }) {
  const { base, site, isAdmin } = useApp();
  const d = useData<Profile>(`${base}/visitors/${encodeURIComponent(id)}`);
  const [forget, setForget] = useState(false);
  const v = d.data?.visitor;
  if (!v)
    return d.error ? (
      <Empty title="Not found">
        {d.error === 'Visitor not found'
          ? 'Visitors without cookies get a new id every day, so older visits may not be linked.'
          : d.error}
      </Empty>
    ) : (
      <Loading />
    );
  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-[22px] font-semibold tracking-[-0.02em]">{titleCase(v.name)}</h2>
        <p className="mt-1 text-[16px] text-ink-2">
          {plural(v.sessions, 'visit')} · {plural(v.pageviews, 'page')} seen
          {v.revenue > 0 ? ` · paid ${money(v.revenue, site.currency)}` : ''}
        </p>
      </header>
      <dl className="grid grid-cols-[100px_1fr] gap-x-3 gap-y-2 text-[16px]">
        <dt className="text-muted">First came</dt>
        <dd className="min-w-0">
          {dateTime(v.first_seen)} from {v.first_source || 'Direct'}
        </dd>
        <dt className="text-muted">Last seen</dt>
        <dd className="min-w-0">
          {dateTime(v.last_seen)} from {v.last_source || 'Direct'}
        </dd>
        <dt className="text-muted">From</dt>
        <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
          {v.countries.map((c) => (
            <span key={c} className="inline-flex items-center gap-1.5">
              <Flag code={c} size={15} /> {countryName(c)}
            </span>
          ))}
        </dd>
        <dt className="text-muted">On</dt>
        <dd className="min-w-0">{v.devices.map(deviceLabel).join(', ')}</dd>
        {v.userId && <SignedIn userKey={v.userId} box={v.box} roles={v.roles} />}
      </dl>
      <section>
        <h3 className="mb-1 text-[15px] text-muted">Every visit</h3>
        <ul className="space-y-0.5">
          {d.data!.sessions.map((x) => (
            <li key={x.session_id}>
              <button
                type="button"
                onClick={() => openVisit(x)}
                className="press block w-full rounded-xl px-2 py-2 text-left hover:bg-hover"
              >
                <span className="block text-[15px] text-muted">{dateTime(x.started)}</span>
                <span className="line-clamp-2 block text-[16px] leading-snug">{storyOf(x, site.currency)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {isAdmin && (
        <div className="pt-2">
          <Button size="sm" variant="danger" icon="trash" onClick={() => setForget(true)}>
            Delete this person's data
          </Button>
          <p className="mt-1.5 text-[15px] text-muted">
            For privacy requests (GDPR, DPDP). Removes their visits and events from every report.
          </p>
        </div>
      )}
      <Confirm
        open={forget}
        onClose={() => setForget(false)}
        title="Delete everything about this person?"
        confirmLabel="Delete data"
        onConfirm={async () => {
          if (
            await attempt(
              () => send('DELETE', `${base}/visitors/${encodeURIComponent(id)}`),
              'Deleted. Reports update in a minute.',
            )
          )
            closePeople();
        }}
      >
        Their visits, events and behavior signals are removed from your analytics. Payments stay in your payment
        provider and in revenue totals.
      </Confirm>
    </div>
  );
}

// the people behind a row

const SHOWN = 30;

/** The visits behind a number at the top of the dashboard (not a row): what to ask for, and what to call them. */
const NUMBER_GROUPS: Record<string, { ask: Record<string, string>; title: string }> = {
  'has~bounced': { ask: { has: 'bounced' }, title: 'Left after one page' },
  'sort~duration': { ask: { sort: 'duration' }, title: 'The longest visits' },
  'sort~pages': { ask: { sort: 'pages' }, title: 'The most pages seen' },
};

/** What the row was, as a title: a flag and "Switzerland", a logo and "Google", a page… */
function GroupTitle({ dim, value, goal }: { dim: string; value: string; goal?: string }) {
  const number = NUMBER_GROUPS[`${dim}~${value}`];
  if (number) return <span className="truncate">{number.title}</span>;
  const icon = ['country', 'source', 'ai_engine', 'browser', 'os', 'device', 'channel', 'referrer_host'].includes(
    dim,
  ) ? (
    <DimIcon dim={dim} value={value} size={22} />
  ) : null;
  const path = dim === 'page' || dim === 'entry_path';
  const text =
    dim === 'goal' ? (goal ?? 'This goal') : dim === 'event' ? capital(didWords(value)) : rowLabel(dim, value);
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {icon}
      <span className={`truncate ${path ? 'font-mono text-[20px]' : ''}`}>{text}</span>
    </span>
  );
}

/**
 * What a row means, the way you'd explain it to a friend. "Direct" is the one everybody asks about: it isn't
 * a place, it's every visit that arrived without saying where it was before. Only said where the name alone
 * doesn't say it.
 */
function meaningOf(dim: string, value: string, channel: string | undefined): string | null {
  if (dim === 'entry_path') return 'Visits that started on this page.';
  if (dim === 'page') return 'Visits that looked at this page.';
  if (dim !== 'source' && dim !== 'channel' && dim !== 'referrer_host' && dim !== 'ai_engine') return null;
  const ch = dim === 'channel' ? value : dim === 'ai_engine' ? 'ai_search' : channel;
  const name = dim === 'channel' ? 'a site like this' : value;
  if (ch === 'direct' || value === 'Direct')
    return 'Visits that arrived with no trail: nothing told us where they were before.';
  if (ch === 'organic_search')
    return dim === 'channel'
      ? 'They searched, saw you in the results and pressed.'
      : `They searched on ${name}, saw you in the results and pressed.`;
  if (ch === 'ai_search')
    return dim === 'channel'
      ? 'An AI assistant put your link in its answer, and they pressed it.'
      : `${name} put your link in its answer, and they pressed it.`;
  if (ch === 'organic_social')
    return dim === 'channel'
      ? 'They pressed a link to you in a post or a profile.'
      : `They pressed a link to you on ${name}.`;
  if (ch === 'paid_search' || ch === 'paid_social' || ch === 'display')
    return dim === 'channel' ? 'They pressed one of your ads.' : `They pressed your ad on ${name}.`;
  if (ch === 'email') return 'They pressed a link in an email.';
  if (ch === 'referral')
    return dim === 'channel'
      ? 'Another website links to you, and they pressed it.'
      : `${name} links to you, and they pressed it.`;
  return null;
}

/**
 * What /direct answers: visits with no trail, split by what we do know about each (api/direct.ts on the
 * server).
 */
interface DirectGroup {
  id: 'back' | 'link' | 'shared' | 'typed';
  visits: number;
  share: number;
  top: Array<{ name: string; visits: number }>;
  own?: number;
  /** back: how many of them had the site still open in a tab */
  open?: number;
}
interface DirectAnswer {
  total: number;
  /** false: this site forgets visitors overnight, so only same-day returns can be seen */
  remembers: boolean;
  groups: DirectGroup[];
}

const DIRECT_SHADES: Record<DirectGroup['id'], string> = {
  back: 'var(--q7)',
  link: 'var(--q6)',
  shared: 'var(--q5)',
  typed: 'var(--q3)',
};

/**
 * "Direct" is not a place, and no sentence makes it one. So instead of explaining the word, show who is in
 * it: people who came back (and what first brought them), people somebody sent a link to, and people who
 * typed the name.
 */
function DirectSplit({ d, filters }: { d: DirectAnswer; filters: Record<string, string> }) {
  const { canEdit } = useApp();
  const groups = d.groups.filter((g) => g.visits > 0);
  const first = d.remembers ? 'First visit, straight' : 'Straight';
  /** `says`: with rows under it. `alone`: when there are none to show. */
  const words: Record<DirectGroup['id'], { title: string; says: string; alone: string }> = {
    back: {
      title: 'Came back',
      says: 'They had been here before. What first brought them:',
      alone: 'They had been here before.',
    },
    link: {
      title: 'Pressed a link that hides its name',
      says: 'On another website, like Claude or ChatGPT for work. The browser said so. They landed on:',
      alone: 'On another website. The browser said so.',
    },
    shared: {
      title: 'Were sent a link',
      says: `${first} to one of these pages. Somebody passed them the link.`,
      alone: `${first} to a page inside your site. Somebody passed them the link.`,
    },
    typed: {
      title: 'Typed your address',
      says: `${first} to your home page. They knew your name.`,
      alone: `${first} to your home page. They knew your name.`,
    },
  };
  const narrowTo = (path: string) => {
    closePanels();
    navigate({ view: 'overview', filters: { ...filters, entry_path: path }, params: {} });
  };
  return (
    <section>
      <h3 className="mb-2.5 text-[16px] font-semibold">Who they are</h3>
      <div className="flex h-3 gap-[3px] overflow-hidden rounded-full" aria-hidden>
        {groups.map((g) => (
          <span
            key={g.id}
            className="h-full min-w-[6px]"
            style={{ flexGrow: g.visits, flexBasis: 0, background: DIRECT_SHADES[g.id] }}
          />
        ))}
      </div>
      <ul className="mt-4 space-y-5">
        {groups.map((g) => {
          const w = words[g.id];
          const rows = [
            ...g.top.map((r) => ({ ...r, own: false })),
            ...(g.own ? [{ name: 'By themselves', visits: g.own, own: true }] : []),
          ].sort((a, b) => b.visits - a.visits);
          const most = Math.max(1, ...rows.map((r) => r.visits));
          return (
            <li key={g.id}>
              <div className="flex items-center gap-2.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: DIRECT_SHADES[g.id] }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 text-[17px] font-semibold tracking-[-0.01em]">{w.title}</span>
                <span className="num shrink-0 text-[22px] leading-none">{g.share}%</span>
              </div>
              <p className="mt-1 pl-5 text-[15px] leading-snug text-muted">{rows.length > 0 ? w.says : w.alone}</p>
              {rows.length > 0 && (
                <ul className="mt-2 space-y-1 pl-5">
                  {rows.map((r) => {
                    const inside = (
                      <>
                        {g.id === 'back' && (
                          <span className="relative shrink-0">
                            <SourceLogo source={r.own ? 'Direct' : r.name} size={16} />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate leading-tight ${g.id === 'shared' || g.id === 'link' ? 'font-mono text-[15px]' : 'text-[16px]'}`}
                          >
                            {r.name}
                          </span>
                          <RowBar under w={(r.visits / most) * 100} />
                        </span>
                        <span className="tnum relative shrink-0 text-[16px] font-semibold">{compact(r.visits)}</span>
                      </>
                    );
                    return (
                      <li key={`${r.own ? 'own' : 'row'}:${r.name}`}>
                        {g.id === 'shared' || g.id === 'link' ? (
                          <button
                            type="button"
                            onClick={() => narrowTo(r.name)}
                            title="See the dashboard for these visits"
                            className="press relative flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left hover:bg-hover"
                          >
                            {inside}
                          </button>
                        ) : (
                          <div className="relative flex h-11 w-full items-center gap-3 rounded-xl px-3">{inside}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {g.id === 'back' && g.open ? (
                <p className="mt-2 pl-5 text-[15px] leading-snug text-muted">
                  <span className="tnum font-semibold text-ink-2">{compact(g.open)}</span> never left: your site was
                  still open in a tab.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!d.remembers && (
        <p className="mt-4 text-[15px] leading-snug text-muted">
          Your site forgets visitors overnight, so someone who returns on another day looks new here.
          {canEdit && (
            <>
              {' '}
              <button
                type="button"
                onClick={() => {
                  closePanels();
                  navigate({ view: 'settings', filters: {}, params: { tab: 'install' } });
                }}
                className="press font-medium text-ink underline underline-offset-2"
              >
                Remember visitors
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}

/**
 * The answer before the list: how many people, how many stayed, what it earned, and the pages they arrived
 * on.
 */
function GroupSummary({ dim, filters, direct }: { dim: string; filters: Record<string, string>; direct: boolean }) {
  const { base, route, site } = useApp();
  const o = useData<Overview>(`${base}/overview?${statsQuery({ ...route, filters })}`).data?.current;
  const landed = useData<Row[]>(
    dim === 'entry_path'
      ? null
      : `${base}/breakdown?${statsQuery({ ...route, filters }, { dim: 'entry_path', limit: '4' })}`,
  ).data;
  // Direct explains itself by who is in it. Until that answer is here (or when the site is too big for it),
  // nothing else takes its place and then jumps away.
  const split = useData<DirectAnswer | null>(direct ? `${base}/direct?${statsQuery({ ...route, filters })}` : null);
  const who = direct && split.data && split.data.total > 0 ? split.data : null;
  const asking = direct && !who && split.status === null && !split.error;
  if (!o) return <div className="h-[92px] rounded-2xl bg-[var(--sunken)] motion-safe:animate-pulse" aria-busy="true" />;
  const stayed = o.sessions ? Math.max(0, Math.round(100 - o.bounce_rate)) : 0;
  const top = Math.max(1, ...(landed ?? []).map((r) => r.visitors));
  const narrowTo = (path: string) => {
    closePanels();
    navigate({ view: 'overview', filters: { ...filters, entry_path: path }, params: {} });
  };
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-[1fr_1fr_1.25fr] gap-2 sm:grid-cols-3">
        <Fact value={compact(o.visitors)} label={o.visitors === 1 ? 'person' : 'people'} />
        <Fact value={`${stayed}%`} label="stayed" hint="Saw more than one page" />
        {o.revenue > 0 ? (
          <Fact value={money(o.revenue, site.currency, { compact: true })} label={`from ${plural(o.orders, 'sale')}`} />
        ) : (
          <Fact
            value={o.avg_engaged_s > 0 ? duration(o.avg_engaged_s) : '–'}
            label="time each"
            hint="Time each person really spent looking"
          />
        )}
      </div>
      {who && <DirectSplit d={who} filters={filters} />}
      {asking && (
        <div className="h-[120px] rounded-2xl bg-[var(--sunken)] motion-safe:animate-pulse" aria-busy="true" />
      )}
      {!who && !asking && landed && landed.length > 0 && (
        <section>
          <h3 className="mb-2 text-[16px] font-semibold">Where they landed</h3>
          <ul className="space-y-1">
            {landed.map((r) => (
              <li key={r.name}>
                <button
                  type="button"
                  onClick={() => narrowTo(r.name)}
                  title="See the dashboard for these visits"
                  className="press group relative flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate leading-tight ${r.name === '/' ? 'text-[16px]' : 'font-mono text-[15px]'}`}
                    >
                      {r.name === '/' ? 'Home page' : r.name}
                    </span>
                    <RowBar under w={(r.visitors / top) * 100} />
                  </span>
                  <span className="tnum w-[48px] shrink-0 text-right text-[16px] font-semibold">
                    {compact(r.visitors)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {direct && (
        <button
          type="button"
          onClick={() => {
            closePanels();
            navigate({ view: 'links', filters: {}, params: {} });
          }}
          className="press flex w-full items-center gap-3 rounded-2xl bg-[var(--sunken)] px-4 py-3 text-left hover:bg-hover"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] font-semibold">Give your links a trail</span>
            <span className="mt-0.5 block text-[15px] text-muted">
              Share a tracked link, and these visits say where they came from.
            </span>
          </span>
          <Icon name="chevronRight" size={16} className="shrink-0 text-faint" />
        </button>
      )}
    </div>
  );
}

function Fact({ value, label, hint }: { value: ReactNode; label: string; hint?: string }) {
  return (
    <div className="rounded-2xl bg-[var(--sunken)] px-3.5 py-3" title={hint}>
      <div className="num truncate text-[22px] leading-none sm:text-[26px]">{value}</div>
      <div className="mt-1.5 truncate text-[15px] text-muted">{label}</div>
    </div>
  );
}

function GroupPanel({ dim, value }: { dim: string; value: string }) {
  const { base, route, site } = useApp();
  const number = NUMBER_GROUPS[`${dim}~${value}`];
  const filters = number ? route.filters : { ...route.filters, [dim]: value };
  const d = useData<{ total: number; sessions: Visit[] }>(
    `${base}/sessions?${statsQuery({ ...route, filters }, { sort: 'recent', limit: String(SHOWN), ...(number?.ask ?? {}) })}`,
  );
  const goals = useData<{ goals: Array<{ id: string; name: string }> }>(
    dim === 'goal' ? `${base}/goals?period=${route.period}` : null,
  );
  const goal = goals.data?.goals.find((g) => g.id === value)?.name;
  const period = PERIOD_LABELS[route.period];
  const when =
    route.period === 'custom'
      ? 'in these dates'
      : /^Last \d/.test(period)
        ? `in the ${period.toLowerCase()}`
        : period.toLowerCase();
  const rows = d.data?.sessions ?? [];
  const total = d.data?.total ?? 0;
  const named = rowLabel(dim, value);
  const label = dim === 'goal' ? (goal ?? 'this goal') : typeof named === 'string' ? named : value;
  const meaning = number ? null : meaningOf(dim, value, rows[0]?.channel);
  const direct = (dim === 'source' && value === 'Direct') || (dim === 'channel' && value === 'direct');
  // Leaving for a narrowed page closes every panel, the "Details" list it may have come from too.
  const narrow = () => {
    closePanels();
    navigate({ view: route.view === 'live' || route.view === 'watch' ? 'overview' : route.view, filters, params: {} });
  };
  return (
    <div className="space-y-5">
      <header>
        <h2 className="text-[22px] font-semibold tracking-[-0.02em]">
          <GroupTitle dim={dim} value={value} goal={goal} />
        </h2>
        {meaning && <p className="mt-2 text-[17px] leading-snug text-ink-2">{meaning}</p>}
      </header>
      {d.data && total > 1 && !number && <GroupSummary dim={dim} filters={filters} direct={direct} />}
      {d.data && total > 1 && (
        <h3 className="text-[16px] font-semibold">
          {total > rows.length
            ? `The latest ${rows.length} of ${compact(total)} visits`
            : `${plural(total, 'visit')} ${when}`}
        </h3>
      )}
      {!d.data ? (
        // A lost connection keeps trying by itself (api.ts), so this says that instead of a browser's error
        // words.
        d.error ? (
          <Empty title="Getting these visits again">This fills in by itself in a moment.</Empty>
        ) : (
          <Loading />
        )
      ) : total === 0 ? (
        <p className="text-[16px] text-muted">No visits {when}. Try a longer period at the top.</p>
      ) : total === 1 && rows[0] ? (
        // One of anything: the visit itself, at once.
        <VisitPanel token={`${rows[0].session_id}~${parseTime(rows[0].started)}`} seed={rows[0]} />
      ) : (
        <ul className="-mx-2 space-y-0.5">
          {rows.map((s) => (
            <li key={s.session_id}>
              <PersonLine s={s} currency={site.currency} shared={number ? undefined : dim} />
            </li>
          ))}
        </ul>
      )}
      {d.data && total > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {total > rows.length && (
            <Button
              size="sm"
              icon="visitors"
              onClick={() => {
                closePanels();
                navigate({ view: 'visitors', filters, params: {} });
              }}
            >
              All {compact(total)} visits
            </Button>
          )}
          {!number && (
            <Button size="sm" icon="filter" onClick={narrow}>
              The whole dashboard for {label.length > 28 ? 'these visits' : label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// who paid

interface PaymentDetail extends Payment {
  links: { payment?: string; customer?: string };
  /** who they are (ranktape.identify), locked with the owner's key: opened in this browser */
  box: string;
  roles: string[];
}

/** The buyer's name and email when they were signed in, opened here with the owner's key. */
function BuyerName({ userKey, box }: { userKey: string; box: string }) {
  const { site } = useApp();
  const who = useWho(site.id, userKey, box);
  const told =
    who.state === 'open'
      ? [who.traits.name, who.traits.email].filter(Boolean).join(' · ') || who.id
      : `User ${shortKey(userKey)}`;
  return <div className="truncate text-[16px] text-ink">{told}</div>;
}

const PROVIDER_NAMES: Record<string, string> = {
  stripe: 'Stripe',
  razorpay: 'Razorpay',
  lemonsqueezy: 'Lemon Squeezy',
  paddle: 'Paddle',
  polar: 'Polar',
  dodo: 'Dodo Payments',
  cashfree: 'Cashfree',
  shopify: 'Shopify',
  woocommerce: 'WooCommerce',
  api: 'your server',
  client: 'your site',
};

/** How we know which visit a payment came from, in plain words. */
const MATCHED: Record<string, string> = {
  return: 'They came back to your site from paying, so we know the visit.',
  timing: 'They paid moments after this visit.',
  ref: 'Your checkout told us the exact visit.',
  customer: 'A customer we already knew from an earlier payment.',
  email: 'Matched by the email they paid with.',
  landing: 'They came through your store’s landing page.',
  none: 'Not tied to a visit yet. Your AI can link your checkout, so every sale shows the visit it came from.',
};

/** One payment: who paid, where they came from, how we know, and everything they did before paying. */
function PaymentPanel({ provider, tx }: { provider: string; tx: string }) {
  const { base, site, route, isAdmin } = useApp();
  const d = useData<PaymentDetail>(
    `${base}/payments/${encodeURIComponent(provider)}/${encodeURIComponent(tx)}?period=${route.period}`,
  );
  const p = d.data;
  if (!p)
    return d.error ? (
      <Empty title="Payment not found">
        {d.status === 403 ? 'Only workspace members see single payments.' : d.error}
      </Empty>
    ) : (
      <Loading />
    );
  const person = p.user_id ? `user:${p.user_id}` : p.visitor_id;
  const visit = {
    ...p,
    session_id: p.session_id ?? '',
    channel: p.channel ?? '',
    source: p.source ?? '',
    link_id: p.link_id ?? '',
  } as unknown as Visit;
  const extra = customerWords(p, site.currency);
  return (
    <div className="space-y-7">
      <header>
        <div className={`num text-[40px] leading-none ${p.amount_site < 0 ? 'text-[var(--critical)]' : ''}`}>
          {money(p.amount_site, site.currency)}
        </div>
        <p className="mt-2.5 text-[17px] font-medium">{paidWords(p, site.currency)}</p>
        <p className="mt-0.5 text-[15px] text-muted">
          {dateTime(p.at)} ({timeAgo(p.at)}) · through {PROVIDER_NAMES[p.provider] ?? p.provider}
          {p.currency !== site.currency ? ` · ${money(Math.abs(p.amount), p.currency)} paid` : ''}
        </p>
      </header>

      <section>
        <h3 className="mb-2.5 text-[15px] text-muted">Who paid</h3>
        <div className="flex items-start gap-3">
          <BuyerBadge p={p} size={48} />
          <div className="min-w-0 flex-1">
            <div className="text-[20px] font-semibold tracking-[-0.01em]">{titleCase(p.who ?? 'A buyer')}</div>
            {p.user_id && <BuyerName userKey={p.user_id} box={p.box} />}
            {p.country && (
              <div className="mt-0.5 truncate text-[15px] text-ink-2">
                {placeOf({ city: p.city ?? '', region: p.region, country: p.country }, true)}
              </div>
            )}
            {(p.device || p.browser) && (
              <div className="truncate text-[15px] text-muted">
                {[deviceLabel(p.device ?? ''), p.os, p.browser].filter((x) => x && x !== 'Unknown').join(' · ')}
              </div>
            )}
            {extra && (
              <div className="mt-1 text-[15px] text-ink-2">
                {extra[0]!.toUpperCase() + extra.slice(1)}
                {p.first_paid_at && (p.customer_payments ?? 0) > 1 ? `, since ${shortDate(p.first_paid_at)}` : ''}.
              </div>
            )}
            {(p.links.payment || p.links.customer) && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[16px] font-medium">
                {p.links.payment && (
                  <a
                    href={p.links.payment}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1.5 hover:underline"
                  >
                    This payment in {PROVIDER_NAMES[p.provider]}{' '}
                    <Icon name="external" size={14} className="text-muted" />
                  </a>
                )}
                {p.links.customer && (
                  <a
                    href={p.links.customer}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1.5 hover:underline"
                  >
                    The customer in {PROVIDER_NAMES[p.provider]}{' '}
                    <Icon name="external" size={14} className="text-muted" />
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {unlinked(p) ? (
        <section>
          <h3 className="mb-2 text-[15px] text-muted">Where they came from</h3>
          <p className="text-[16px] text-ink-2">{MATCHED.none}</p>
        </section>
      ) : (
        <>
          <FoundYou s={visit} />
          <p className="-mt-4 text-[15px] text-muted">{MATCHED[p.attributed] ?? ''}</p>
        </>
      )}

      {person && <BeforePaying person={person} at={p.at} paidIn={p.session_id} />}

      {isAdmin && <RemovePayment p={p} />}
    </div>
  );
}

/** A test purchase or a duplicate: gone from every report (the provider keeps it). */
function RemovePayment({ p }: { p: Payment }) {
  const { base } = useApp();
  const [ask, setAsk] = useState(false);
  return (
    <div className="pt-2">
      <button
        type="button"
        onClick={() => setAsk(true)}
        className="press text-[16px] font-medium text-[var(--critical)] hover:underline"
      >
        Remove this payment
      </button>
      <p className="mt-1 text-[15px] text-muted">
        For a test purchase or a duplicate. Your payment provider isn't changed.
      </p>
      <Confirm
        open={ask}
        onClose={() => setAsk(false)}
        title="Remove this payment?"
        confirmLabel="Remove payment"
        onConfirm={async () => {
          if (
            await attempt(
              () => send('DELETE', `${base}/payments/${encodeURIComponent(p.provider)}/${encodeURIComponent(p.tx_id)}`),
              'Payment removed',
            )
          )
            closePeople();
        }}
      >
        It disappears from every report. Your payment provider is not changed.
      </Confirm>
    </div>
  );
}

/** Their visits up to the payment, oldest first: how long it took, and which visit they paid in. */
function BeforePaying({ person, at, paidIn }: { person: string; at: number; paidIn: string | null }) {
  const { base, site } = useApp();
  const d = useData<Profile>(`${base}/visitors/${encodeURIComponent(person)}`);
  if (!d.data) return d.error ? null : <Loading />;
  // A little slack: the provider's clock and ours can differ by a few minutes.
  const all = d.data.sessions;
  const before = all.filter((x) => parseTime(x.started) <= at + 10 * 60_000).reverse();
  const after = all.length - before.length;
  if (!before.length) return null;
  const first = before[0]!;
  const days = Math.floor((at - parseTime(first.started)) / 86_400_000);
  const looking = before.reduce((n, x) => n + (x.looking_s ?? 0), 0);
  const pages = before.reduce((n, x) => n + x.pages, 0);
  const lead = before.length === 1 ? 'Paid on their first visit' : `Paid on visit ${before.length}`;
  return (
    <section>
      <h3 className="mb-2 text-[15px] text-muted">Before paying</h3>
      <p className="text-[17px] font-semibold leading-snug">
        {lead}
        {days >= 1
          ? `, ${plural(days, 'day')} after they first came`
          : before.length > 1
            ? ', the same day they first came'
            : ''}
        .
      </p>
      <p className="mt-1 text-[15px] text-muted">
        {plural(pages, 'page')} seen · {duration(looking)} looking in all · first came from {first.source || 'Direct'}
        {after > 0 ? ` · came back ${plural(after, 'time')} since` : ''}
      </p>
      <ol className="mt-2 space-y-0.5">
        {before.slice(-8).map((x) => (
          <li key={x.session_id}>
            <button
              type="button"
              onClick={() => openVisit(x)}
              className="press block w-full rounded-xl px-2 py-2 text-left hover:bg-hover"
            >
              <span className="block text-[15px] text-muted">
                {dateTime(x.started)}
                {x.session_id === paidIn ? ' · paid in this visit' : ''}
              </span>
              <span
                className={`line-clamp-2 block text-[16px] leading-snug ${x.session_id === paidIn ? 'font-semibold' : ''}`}
              >
                {storyOf(x, site.currency)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {before.length > 8 && (
        <p className="px-2 pt-1 text-[15px] text-muted">and {plural(before.length - 8, 'earlier visit')}</p>
      )}
    </section>
  );
}

/** Who paid in these dates (only those one source brought, when given). */
const PAID_NOUNS: Record<string, string> = {
  country: 'country',
  region: 'region',
  city: 'city',
  device: 'device',
  browser: 'browser',
  os: 'system',
  entry_path: 'first page',
  referrer_host: 'site that sent them',
  utm_campaign: 'campaign',
  utm_term: 'search words',
  ai_engine: 'AI',
  link_id: 'tracked link',
};

/** What a list of payments is about, in words: "not tied to a visit", "Switzerland", "country unknown". */
function paidSubject(dim: string, value: string): string {
  if ((dim === 'source' && value === 'Unattributed') || (dim === 'channel' && value === 'unattributed'))
    return 'not tied to a visit';
  if (!value) return `${PAID_NOUNS[dim] ?? 'detail'} unknown`;
  const l = rowLabel(dim, value);
  return typeof l === 'string' ? l : value;
}

function PaymentsPanel({ dim, value }: { dim?: string; value?: string }) {
  const { base, route, site } = useApp();
  const q = statsQuery({ ...route, filters: {} }, { limit: '50', ...(dim ? { [dim]: value ?? '' } : {}) });
  const d = useData<{ payments: Payment[] }>(`${base}/payments?${q}`);
  const period = PERIOD_LABELS[route.period];
  const when =
    route.period === 'custom'
      ? 'in these dates'
      : /^Last \d/.test(period)
        ? `in the ${period.toLowerCase()}`
        : period.toLowerCase();
  const rows = d.data?.payments ?? [];
  const total = rows.reduce((n, p) => n + p.amount_site, 0);
  return (
    <div className="space-y-5">
      <header>
        <h2 className="text-[22px] font-semibold tracking-[-0.02em]">
          {dim && value !== undefined ? (
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="shrink-0">Who paid ·</span>
              {value && paidSubject(dim, value) !== 'not tied to a visit' ? (
                <GroupTitle dim={dim} value={value} />
              ) : (
                <span className="truncate">{paidSubject(dim, value)}</span>
              )}
            </span>
          ) : (
            'Who paid'
          )}
        </h2>
        <p className="mt-1 text-[16px] text-ink-2">
          {d.data
            ? `${plural(rows.length, 'payment')}${rows.length === 50 ? '+' : ''}, ${money(total, site.currency)} ${when}`
            : ' '}
        </p>
      </header>
      {!d.data ? (
        d.error ? (
          <Empty title="Payments aren't available">
            {d.status === 403 ? 'Only workspace members see single payments.' : d.error}
          </Empty>
        ) : (
          <Loading />
        )
      ) : !rows.length ? (
        <p className="text-[16px] text-muted">No payments {when}.</p>
      ) : (
        <ul className="-mx-2 space-y-0.5">
          {rows.map((p) => (
            <li key={p.provider + p.tx_id}>
              <PaymentLine p={p} currency={site.currency} shared={dim} />
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <Button size="sm" icon="revenue" onClick={() => navigate({ view: 'revenue', params: { tab: 'payments' } })}>
          Every payment
        </Button>
      )}
    </div>
  );
}

// the panel

function Loading() {
  return (
    <div className="grid h-40 place-items-center text-muted">
      <Spinner size={20} />
    </div>
  );
}

/** Back to the list a visit was opened from. */
function Back({ label, onClick }: { label: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press -ml-2 inline-flex h-9 max-w-full items-center gap-1 rounded-[10px] px-2 text-[16px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
    >
      <Icon name="chevronLeft" size={17} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

const split = (v?: string) => {
  const i = v ? v.indexOf('~') : -1;
  return v && i > 0 ? { dim: v.slice(0, i), value: v.slice(i + 1) } : null;
};

interface Level {
  key: string;
  /** what Back says when this level is under the one on top */
  name: ReactNode;
  /** what closing this level removes from the address */
  clear: Record<string, null>;
  body: ReactNode;
}

/**
 * Reads the address and shows the top of the stack: a list (who=, paid=), then a payment, a person and a
 * visit, each one level deeper. Back returns to the level underneath; the cross closes them all.
 */
export default function PeopleLayer() {
  const { route } = useApp();
  const { who, paid, pay, visitor, session, live } = route.params;
  const group = split(who);
  const by = paid && paid !== 'all' ? split(paid) : null;
  const payment = split(pay);
  const levels: Level[] = [];
  if (group)
    levels.push({
      key: `who:${who}`,
      name: <GroupTitle dim={group.dim} value={group.value} />,
      clear: { who: null },
      body: <GroupPanel dim={group.dim} value={group.value} />,
    });
  else if (paid)
    levels.push({
      key: `paid:${paid}`,
      name: by ? `Who paid · ${paidSubject(by.dim, by.value)}` : 'Who paid',
      clear: { paid: null },
      body: <PaymentsPanel dim={by?.dim} value={by?.value} />,
    });
  if (payment)
    levels.push({
      key: `pay:${pay}`,
      name: 'This payment',
      clear: { pay: null, visitor: null, session: null, live: null },
      body: <PaymentPanel provider={payment.dim} tx={payment.value} />,
    });
  if (visitor)
    levels.push({
      key: `visitor:${visitor}`,
      name: 'This person',
      clear: { visitor: null, session: null, live: null },
      body: <PersonPanel id={visitor} />,
    });
  if (session || live)
    levels.push({
      key: `visit:${session ?? live}`,
      name: 'This visit',
      clear: { session: null, live: null },
      body: <VisitPanel token={session} live={session ? undefined : live} />,
    });
  const top = levels[levels.length - 1];
  if (!top) return null;
  const under = levels[levels.length - 2];
  return (
    <Drawer
      open
      onClose={closePeople}
      width={600}
      title={under ? <Back label={under.name} onClick={() => setParams(top.clear)} /> : ''}
    >
      <div key={top.key}>{top.body}</div>
    </Drawer>
  );
}
