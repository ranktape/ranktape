import {
  classifyTraffic,
  detectBot,
  POSTHOG_ID,
  normalizeHost,
  parseUA,
  readCampaign,
  type ParsedUA,
  type Traffic,
  type TrafficInput,
} from '@ranktape/shared';
import { arrivalOf, type ArrivalRow } from './arrivals';
import { privateArea, type PrivateVisit } from '../private/private';
import type { TrackPayload, SignalKind } from '@ranktape/shared';
import type { ClickRow, EventRow, SignalRow, BotHitRow } from '../db/clickhouse';
import { chTime } from '../db/clickhouse';
import { dailySalt, getSite, hostAllowed, yesterdaySalt, type Site } from '../db/app';
import { config } from '../config';
import { NO_GEO, type Geo } from '../lib/http';
import { globSet } from '../lib/glob';
import { resolveSessionLink } from '../links/store';
import { identify, identityOf, userForVisitor } from './identity';
import { recordable, watched } from '../areas/areas';
import { PUBLIC_KEY_RE } from '@ranktape/shared/src/seal';
import { hideTyped, typedIn } from '@ranktape/shared/src/typed';
import { checkoutIdIn, notePaymentReturn, returnIdsIn } from '../revenue/attribution';
import { posing } from './posing';
import { Follow } from './follow';
import { SessionStore, type SessionAttrs } from './sessions';

export const sessions = new SessionStore();
const follow = new Follow();
const openVisit = (site: Site, now: number) => (visitor: string) =>
  sessions.peek(site.id + '|' + visitor, now) !== null;

export interface HitContext {
  ua: string;
  ip: string;
  now: number;
  geo?: Geo;
  /** older callers (demo seeder) pass just a country */
  country?: string;
  region?: string;
  city?: string;
}

type HitKind = 'pageview' | 'engagement' | 'event' | 'revenue' | 'identify' | 'ping' | 'clicks';

export interface HitOk {
  ok: true;
  kind: HitKind;
  site: Site;
  /** row to store (null for live pings, which are never stored) */
  event: EventRow | null;
  signals: SignalRow[];
  /** clicks to store (only on 'clicks' hits) */
  clicks: ClickRow[];
  visitorId: string;
  session: { id: string; isNew: boolean; started: number; pageviews: number };
  attrs: SessionAttrs;
  ua: ParsedUA;
  geo: Geo;
  path: string;
  title: string;
  url: URL;
  /** engagement hits: 0 = still on the page, 1 = tab hidden, 2 = page closing */
  leaving: 0 | 1 | 2;
  /** pageviews: fingerprint of the site's own files, to notice a new deploy */
  fingerprint: string;
  /** the first page of a new visit: the flight recorder's line for it (ingest/arrivals.ts) */
  arrival?: ArrivalRow;
}

export type HitResult =
  | HitOk
  | { ok: false; reason: 'bot'; bot?: BotHitRow; site?: Site }
  /** a robot that says it is a person, or one sent with a made-up "came from" (ingest/posing.ts) */
  | { ok: false; reason: 'posing' | 'spam'; site: Site }
  /** inside a private area: never part of the website's numbers; `visit` is set when a page was opened */
  | { ok: false; reason: 'private'; site: Site; visit?: PrivateVisit }
  /** our script on a page that isn't the site's (a copy of it, a test address): kept out of the numbers */
  | { ok: false; reason: 'host'; site: Site; page: string }
  | { ok: false; reason: 'invalid' | 'unknown_site' | 'excluded' | 'stale' | 'unwatched' };

const SIGNAL_KINDS = new Set<SignalKind>(['rage', 'dead', 'hesitate', 'copy', 'error', 'exit']);
const HIT_TYPES = new Set(['pageview', 'engagement', 'event', 'ping', 'identify', 'clicks']);
const CLICK_KINDS = new Set(['c', 'r', 'd']);
const MAX_CLICKS_PER_HIT = 30;
const VID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function hashVisitor(salt: string, siteId: string, ip: string, ua: string): string {
  const h = new Bun.CryptoHasher('sha256');
  h.update(salt + '|' + siteId + '|' + ip + '|' + ua);
  return h.digest('hex').slice(0, 20);
}

function cleanPath(url: URL): string {
  let p: string;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    p = url.pathname;
  }
  p = p.slice(0, 500);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

function num(v: unknown, max: number): number {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n), max);
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

const excludeCache = new Map<string, (path: string) => boolean>();
function excluded(site: Site, path: string, ip: string): boolean {
  const s = site.settings;
  if (s.excludeIps?.length && s.excludeIps.includes(ip)) return true;
  if (!s.excludePaths?.length) return false;
  const key = site.id + '|' + s.excludePaths.join('\u0001');
  let hidden = excludeCache.get(key);
  if (!hidden) {
    // Matched without a regular expression: no pattern an owner types can slow a visit down (lib/glob.ts).
    hidden = globSet(s.excludePaths);
    if (excludeCache.size > 1000) excludeCache.clear();
    excludeCache.set(key, hidden);
  }
  return hidden(path);
}

function sameSite(referrer: string, pageHost: string): boolean {
  try {
    return normalizeHost(new URL(referrer).hostname) === normalizeHost(pageHost);
  } catch {
    return true;
  }
}

/** Does this page view name a place the open visit didn't come from? */
function arrivedFromElsewhere(t: Traffic, linkId: string, open: SessionAttrs): boolean {
  if (t.channel === 'internal' || t.channel === 'direct') return false;
  if (linkId) return linkId !== open.link_id;
  return t.source.slice(0, 100) !== open.source;
}

/**
 * Cookieless visitor id: a daily-rotating hash. Right after midnight (UTC) we also check yesterday's hash, so
 * a visit that is in progress stays one visit.
 */
async function cookielessVisitor(site: Site, ctx: HitContext): Promise<string> {
  const today = hashVisitor(await dailySalt(new Date(ctx.now)), site.id, ctx.ip, ctx.ua);
  const sinceMidnight = ctx.now % 86_400_000;
  if (sinceMidnight < config.sessionTimeoutMs && !sessions.peek(site.id + '|' + today, ctx.now)) {
    const ySalt = await yesterdaySalt(new Date(ctx.now));
    if (ySalt) {
      const prev = hashVisitor(ySalt, site.id, ctx.ip, ctx.ua);
      if (sessions.peek(site.id + '|' + prev, ctx.now)) return prev;
    }
  }
  return today;
}

/**
 * The visit a piece of a sealed recording belongs to (rec/rec.ts). It passes the same doors as a hit: the
 * site's own pages, not left out by the owner, not a private page, not a robot. Then it must be a visit
 * already counted and still open: a recording never starts a visit, and never keeps one alive (pings and page
 * views do that).
 */
export async function visitOf(
  site: Site,
  page: string,
  vidRaw: string | undefined,
  ctx: HitContext,
): Promise<
  | { visitorId: string; sessionId: string; path: string }
  | { refused: 'invalid' | 'host' | 'excluded' | 'private' | 'bot' | 'stale' | 'unwatched' }
> {
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return { refused: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { refused: 'invalid' };
  if (!hostAllowed(site, url.hostname)) return { refused: 'host' };
  const path = cleanPath(url);
  if (excluded(site, path, ctx.ip)) return { refused: 'excluded' };
  if (privateArea(site, path)) return { refused: 'private' };
  if (detectBot(ctx.ua).isBot) return { refused: 'bot' };
  const vid = typeof vidRaw === 'string' && VID_RE.test(vidRaw) ? vidRaw : null;
  const visitorId = vid
    ? 'a_' + vid
    : follow.who(site.id, await cookielessVisitor(site, ctx), ctx.now, openVisit(site, ctx.now));
  // A part of the app the owner chose not to watch, or not to record, or a person in a role they left out.
  if (!(await recordable(site, url.hostname, path, visitorId))) return { refused: 'unwatched' };
  const open = sessions.peek(site.id + '|' + visitorId, ctx.now);
  if (!open) return { refused: 'stale' };
  return { visitorId, sessionId: open.id, path };
}

/**
 * A page view that came a second time because the tag has learned more about who is there
 * (packages/tracker/src/posing.ts): the visit it belongs to, when what it learned is that nobody is. The
 * first one was let in, so the visit is counted.
 */
export async function robotAfterAll(raw: unknown, ctx: HitContext): Promise<{ site: Site; sessionId: string } | null> {
  const p = raw as TrackPayload;
  const site = getSite(String(p?.s ?? ''));
  if (!site || p.t !== 'pageview' || typeof p.h !== 'number' || typeof p.vid === 'string') return null;
  if (posing({ ua: ctx.ua, ip: ctx.ip, now: ctx.now, host: '', h: p.h, pageview: true, numbered: true }) !== 'posing')
    return null;
  const visitor = follow.who(site.id, await cookielessVisitor(site, ctx), ctx.now, openVisit(site, ctx.now));
  const open = sessions.peek(site.id + '|' + visitor, ctx.now);
  return open ? { site, sessionId: open.id } : null;
}

/** The page an address on this website is, as we name pages; nothing for what isn't an address. */
function pathOf(address: string): string | undefined {
  try {
    return cleanPath(new URL(address));
  } catch {
    return undefined;
  }
}

/**
 * Turn one tracker payload into database rows. Pure except for the session store, so the demo-data generator
 * reuses exactly the same logic as live traffic.
 */
export async function processHit(raw: unknown, ctx: HitContext): Promise<HitResult> {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'invalid' };
  const sent = raw as TrackPayload;
  if (typeof sent.s !== 'string' || typeof sent.u !== 'string' || !HIT_TYPES.has(sent.t))
    return { ok: false, reason: 'invalid' };
  // Today's tag hides what people typed before it sends an address; a pinned older one doesn't. Nothing past
  // here sees it.
  const p: TrackPayload = {
    ...sent,
    u: hideTyped(sent.u),
    ...(typeof sent.r === 'string' ? { r: hideTyped(sent.r) } : {}),
  };
  const site = getSite(p.s);
  if (!site) return { ok: false, reason: 'unknown_site' };

  let url: URL;
  try {
    url = new URL(p.u);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'invalid' };
  // Only the site's own domain (plus hosts the owner allowed) can send data for it.
  if (!hostAllowed(site, url.hostname)) return { ok: false, reason: 'host', site, page: url.href };
  const path = cleanPath(url);
  if (excluded(site, path, ctx.ip)) return { ok: false, reason: 'excluded' };

  const bot = detectBot(ctx.ua);
  if (bot.isBot) {
    // A bot that runs scripts (Googlebot and the like) opening a page is a read, never a visit. Only the page
    // view counts: what the tag sends after it (time on page, pings) would count the same read again.
    const reads = p.t === 'pageview' && (bot.category === 'ai' || bot.category === 'search');
    return {
      ok: false,
      reason: 'bot',
      site,
      bot: reads
        ? {
            site_id: site.id,
            ts: chTime(ctx.now),
            bot: bot.name,
            org: bot.org,
            category: bot.category,
            purpose: bot.purpose,
            path,
            status: 200,
            verified: 0,
          }
        : undefined,
    };
  }

  const pageview = p.t === 'pageview';
  const robot = posing({
    ua: ctx.ua,
    ip: ctx.ip,
    now: ctx.now,
    host: url.hostname,
    h: p.h,
    pageview,
    numbered: typeof p.i === 'string' && typeof p.ld === 'string',
    referrer: p.r,
  });
  if (robot) return { ok: false, reason: robot, site };

  const geo: Geo = ctx.geo ?? {
    ...NO_GEO,
    country: (ctx.country || '').toUpperCase(),
    region: ctx.region || '',
    city: ctx.city || '',
  };

  // An address only the owner should open (an admin panel). It never becomes a visit, a visitor or a session:
  // only "someone opened it" is handed on, to be remembered apart from the website's numbers.
  const area = privateArea(site, path);
  if (area) {
    const visit =
      p.t === 'pageview'
        ? {
            site,
            area,
            path,
            ip: ctx.ip,
            ua: parseUA(ctx.ua, num(p.w, 20000)),
            geo,
            status: num(p.st, 599),
            now: ctx.now,
          }
        : undefined;
    return { ok: false, reason: 'private', site, visit };
  }
  const vid = typeof p.vid === 'string' && VID_RE.test(p.vid) ? p.vid : null;
  let visitorId = vid
    ? 'a_' + vid
    : follow.who(site.id, await cookielessVisitor(site, ctx), ctx.now, openVisit(site, ctx.now));
  // The phone left the wifi: the same person under a new number, found by the page they come from
  // (follow.ts).
  const make = `${num(p.w, 20000)}|${str(p.lg, 2)}|${geo.country}|${ctx.ua}`;
  if (!vid && !openVisit(site, ctx.now)(visitorId)) {
    const from = pageview && typeof p.r === 'string' && sameSite(p.r, url.hostname) ? pathOf(p.r) : undefined;
    visitorId =
      follow.find(
        site.id,
        visitorId,
        { pid: pageview ? undefined : str(p.pid, 24), from, make },
        ctx.now,
        openVisit(site, ctx.now),
      ) ?? visitorId;
  }
  const key = site.id + '|' + visitorId;
  // A part of the app, or a role, the owner chose not to watch: its page views, time and clicks aren't kept.
  // Its events and sign-ins are (areas/areas.ts), so a sale or a sign-up made there still counts.
  if (!(await watched(site, p.t, url.hostname, path, visitorId))) return { ok: false, reason: 'unwatched' };
  const ua = parseUA(ctx.ua, num(p.w, 20000));

  // Live pings and clicks only keep an existing visit alive. They are never billed.
  if (p.t === 'ping' || p.t === 'clicks') {
    const s = sessions.keepAlive(key, ctx.now);
    if (!s) return { ok: false, reason: 'stale' };
    const clicks: ClickRow[] = [];
    if (p.t === 'clicks' && Array.isArray(p.c)) {
      for (const c of p.c.slice(0, MAX_CLICKS_PER_HIT)) {
        if (!c || typeof c.s !== 'string') continue;
        const kind = typeof c.k === 'string' && CLICK_KINDS.has(c.k) ? c.k : 'c';
        clicks.push({
          site_id: site.id,
          ts: chTime(ctx.now),
          session_id: s.id,
          visitor_id: visitorId,
          pageview_id: str(p.pid, 24),
          path,
          kind,
          selector: str(c.s, 200),
          label: str(c.l, 60),
          interactive: c.i === 1 ? 1 : 0,
          ex: num(c.ex, 1000),
          ey: num(c.ey, 1000),
          px: num(c.px, 1000),
          py: num(c.py, 1000),
          device: ua.device,
          country: geo.country,
          source: s.attrs.source,
          channel: s.attrs.channel,
        });
      }
    }
    return {
      ok: true,
      kind: p.t,
      site,
      event: null,
      signals: [],
      clicks,
      visitorId,
      session: { id: s.id, isNew: false, started: s.started, pageviews: s.pageviews },
      attrs: s.attrs,
      ua,
      geo,
      path,
      title: '',
      url,
      leaving: 0,
      fingerprint: '',
    };
  }

  // Time on a page belongs to the visit that opened the page. When that visit is already over (a tab left
  // open overnight, or for more than half an hour, then closed), it can't start one: that made visits with no
  // page in them, counted as people but in no list and on no map. A tracker from now on opens a new page when
  // someone comes back.
  if (p.t === 'engagement' && !sessions.peek(key, ctx.now)) return { ok: false, reason: 'stale' };

  const classify = () => {
    const camp = readCampaign(url);
    const input: TrafficInput = {
      referrer: p.t === 'pageview' ? p.r : undefined,
      pageHost: url.hostname,
      utm: camp.utm,
      click: camp.click,
      affiliate: camp.affiliate,
      ua: ctx.ua,
      inApp: p.t === 'pageview' && p.ia === 'telegram' ? 'Telegram' : undefined,
      pointed: p.t === 'pageview' ? str(p.tx, 120).trim() || undefined : undefined,
      reopened: p.t === 'pageview' && Number(p.nt) === 1,
      sent: p.t === 'pageview' && Number(p.hl) === 1 && !p.r,
    };
    const traffic = classifyTraffic(input);
    return { camp, traffic, input, link: resolveSessionLink(site.id, camp.clickId, camp.utm) };
  };
  // The flight recorder (ingest/arrivals.ts): what decided where a new visit came from, and what it decided.
  let decided: { input: TrafficInput; traffic: Traffic } | null = null;
  // The same person opening the site again from somewhere new (a ChatGPT answer, a Reddit post) is a new
  // visit from there, even a minute after the last one. Moving around the site, reloading, or coming back
  // with no clue is not: a reloaded page still says where it first came from, and that is not arriving from
  // there again.
  const open = p.t === 'pageview' ? sessions.peek(key, ctx.now) : null;
  if (open && Number(p.nt) !== 1 && (p.r ? !sameSite(p.r, url.hostname) : url.search)) {
    const { traffic, link } = classify();
    if (arrivedFromElsewhere(traffic, link.link_id, open.attrs)) sessions.end(key);
  }

  // Only a new visit needs to know who the visitor is logged in as (one database read, never per page view).
  const knownUser = sessions.peek(key, ctx.now) ? '' : await userForVisitor(site.id, visitorId);
  const sess = sessions.touch(
    key,
    ctx.now,
    (): SessionAttrs => {
      const { camp, traffic: t, link, input } = classify();
      decided = { input, traffic: t };
      const internal = t.channel === 'internal';
      return {
        entry_path: path,
        // A visit can't come from the site itself. One that starts on a link inside the site is a tab that
        // was left open and picked up again after the visit had ended: no trail, but not somebody arriving
        // either.
        channel: internal ? 'direct' : t.channel,
        source: internal ? 'Direct' : t.source.slice(0, 100),
        ai_engine: t.aiEngine,
        referrer_host: internal ? '' : t.referrerHost,
        referrer_path: internal ? '' : t.referrerPath,
        via: link.link_id ? (internal ? '' : 'link') : internal ? 'reopen' : t.via,
        utm_source: camp.utm.source ?? '',
        utm_medium: camp.utm.medium ?? '',
        utm_campaign: camp.utm.campaign ?? '',
        utm_term: camp.utm.term ?? '',
        utm_content: camp.utm.content ?? '',
        link_id: link.link_id,
        click_id: link.click_id,
        user_id: knownUser,
      };
    },
    p.t === 'pageview',
  );

  // Leaving for a checkout, or back from it: the address names the payment, which ties the sale to this visit
  // without any code on the checkout.
  if (p.t === 'pageview' || p.ck) {
    const paid = p.t === 'pageview' ? returnIdsIn(url) : checkoutIdIn(p.ck);
    if (paid.length) {
      const { user_id: _user, ...attrs } = sess.attrs;
      void notePaymentReturn(
        site,
        paid,
        {
          ...attrs,
          visitor_id: visitorId,
          session_id: sess.id,
          last_ts: ctx.now,
          country: geo.country,
          region: geo.region,
          city: geo.city,
        },
        ctx.now,
      ).catch((e) => console.error('[revenue] return page', (e as Error).message));
    }
  }

  const props: Record<string, string> = {};
  if (p.p && typeof p.p === 'object') {
    for (const [k, v] of Object.entries(p.p).slice(0, 30)) props[String(k).slice(0, 60)] = String(v).slice(0, 300);
  }
  // PostHog's browser id, so a PostHog event finds this visit (connect/posthog.ts). Dropped here for every
  // site that didn't connect PostHog: we don't keep another tool's id without a reason.
  if (p.t === 'pageview' && site.settings.posthog && typeof p.ph === 'string' && POSTHOG_ID.test(p.ph)) props.ph = p.ph;

  let kind: HitKind = p.t;
  if (p.t === 'identify') {
    // Sealed in the visitor's browser; an older tracker's id and details are locked here and only the box is
    // kept.
    const key = site.settings.rec?.key;
    const who = await identityOf(p, key && PUBLIC_KEY_RE.test(key) ? key : null);
    if (!who) return { ok: false, reason: 'invalid' };
    await identify(site.id, visitorId, who, ctx.now);
    sess.attrs.user_id = who.key;
  }

  const hasRevenue = p.t === 'event' && p.rv && isFinite(Number(p.rv.a)) && Number(p.rv.a) !== 0;
  // When payments come from webhooks, browser-reported revenue is kept as a plain event (no double counting).
  const isRevenue = Boolean(hasRevenue && site.settings.revenueSource !== 'server');
  if (hasRevenue && !isRevenue) {
    props.revenue_amount = String(p.rv!.a);
    props.revenue_currency = str(p.rv!.c, 3).toUpperCase();
  }
  if (isRevenue) kind = 'revenue';
  const e = p.t === 'engagement' && p.e && typeof p.e === 'object' ? p.e : null;

  const event: EventRow = {
    site_id: site.id,
    ts: chTime(ctx.now),
    type: kind,
    name: p.t === 'event' ? str(p.n, 120) : '',
    visitor_id: visitorId,
    session_id: sess.id,
    pageview_id: str(p.pid, 24),
    hostname: normalizeHost(url.hostname),
    path,
    ...sess.attrs,
    country: geo.country,
    region: geo.region,
    city: geo.city,
    lat: geo.lat,
    lon: geo.lon,
    device: ua.device,
    browser: ua.browser,
    os: ua.os,
    screen_w: num(p.w, 20000),
    props,
    revenue: isRevenue ? Math.round(Number(p.rv!.a) * 100) / 100 : 0,
    currency: isRevenue ? str(p.rv!.c, 3).toUpperCase() || site.currency : '',
    engaged_ms: e ? num(e.ms, 30 * 60 * 1000) : 0,
    hand: e?.hn === 1 ? 1 : 0,
    status: pageview ? num(p.st, 599) : 0,
    scroll_pct: e ? num(e.sc, 100) : 0,
    rage_clicks: e ? num(e.rc, 500) : 0,
    dead_clicks: e ? num(e.dc, 500) : 0,
    hesitations: e ? num(e.hz, 500) : 0,
    tab_aways: e ? num(e.ta, 500) : 0,
    copies: e ? num(e.cp, 500) : 0,
    errors: e ? num(e.er, 500) : 0,
    exit_intent: e ? num(e.ex, 1) : 0,
    lcp_ms: e ? num(e.lcp, 120_000) : 0,
    cls: e && isFinite(Number(e.cls)) ? Math.min(Math.max(Number(e.cls), 0), 50) : 0,
    inp_ms: e ? num(e.inp, 60_000) : 0,
    lang: p.t === 'pageview' && /^[a-z]{2}$/.test(p.lg ?? '') ? p.lg! : '',
  };

  const signals: SignalRow[] = [];
  // A password or an email in the address, put there by the site itself (a form pressed before its script
  // came, a link from page to page). One brought by a link from elsewhere, like a newsletter's, isn't the
  // site's doing.
  if (p.t === 'pageview' && Number(p.nt) !== 1 && p.r && sameSite(p.r, url.hostname)) {
    const typed = typedIn(url);
    if (typed)
      signals.push({
        site_id: site.id,
        ts: event.ts,
        session_id: sess.id,
        visitor_id: visitorId,
        pageview_id: event.pageview_id,
        path,
        kind: 'typed',
        selector: typed.what,
        label: typed.key,
        value: 1,
      });
  }
  if (e && Array.isArray(e.sig)) {
    for (const s of e.sig.slice(0, 30)) {
      if (!s || !SIGNAL_KINDS.has(s.k)) continue;
      signals.push({
        site_id: site.id,
        ts: event.ts,
        session_id: sess.id,
        visitor_id: visitorId,
        pageview_id: event.pageview_id,
        path,
        kind: s.k,
        selector: str(s.s, 200),
        label: str(s.l, 80),
        value: num(s.v, 3_600_000),
      });
    }
  }

  if (pageview && !vid) follow.opened(site.id, visitorId, { pid: event.pageview_id, path, make }, ctx.now);

  // Set inside the session's first moment above; TypeScript can't see that, so it is read back here.
  const made = decided as { input: TrafficInput; traffic: Traffic } | null;
  return {
    ok: true,
    kind,
    site,
    event,
    signals,
    clicks: [],
    visitorId,
    session: { id: sess.id, isNew: sess.isNew, started: sess.started, pageviews: sess.pageviews },
    attrs: sess.attrs,
    ua,
    geo,
    path,
    title: p.t === 'pageview' ? str(p.ti, 120) : '',
    url,
    leaving: e && (e.x === 1 || e.x === 2) ? e.x : 0,
    fingerprint: p.t === 'pageview' ? str(p.fp, 20) : '',
    // Whatever hit starts the visit (a click on a tab left open overnight starts one too, and its page comes
    // after).
    arrival:
      sess.isNew && made
        ? arrivalOf({ siteId: site.id, ts: ctx.now, sessionId: sess.id, visitorId }, url, made.input, made.traffic)
        : undefined,
  };
}
