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
import { sentByItself } from '../analytics/found';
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
  country?: string;
  region?: string;
  city?: string;
}

type HitKind = 'pageview' | 'engagement' | 'event' | 'revenue' | 'identify' | 'ping' | 'clicks';

export interface HitOk {
  ok: true;
  kind: HitKind;
  site: Site;
  event: EventRow | null;
  signals: SignalRow[];
  clicks: ClickRow[];
  visitorId: string;
  session: { id: string; isNew: boolean; started: number; pageviews: number };
  attrs: SessionAttrs;
  ua: ParsedUA;
  geo: Geo;
  path: string;
  title: string;
  url: URL;
  billable: boolean;
  leaving: 0 | 1 | 2;
  fingerprint: string;
  arrival?: ArrivalRow;
}

export type HitResult =
  | HitOk
  | { ok: false; reason: 'bot'; bot?: BotHitRow; site?: Site }
  | { ok: false; reason: 'posing' | 'spam'; site: Site }
  | { ok: false; reason: 'private'; site: Site; visit?: PrivateVisit }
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

function arrivedFromElsewhere(t: Traffic, linkId: string, open: SessionAttrs): boolean {
  if (t.channel === 'internal' || t.channel === 'direct') return false;
  if (linkId) return linkId !== open.link_id;
  return t.source.slice(0, 100) !== open.source;
}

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
  if (!(await recordable(site, url.hostname, path, visitorId))) return { refused: 'unwatched' };
  const open = sessions.peek(site.id + '|' + visitorId, ctx.now);
  if (!open) return { refused: 'stale' };
  return { visitorId, sessionId: open.id, path };
}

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

function pathOf(address: string): string | undefined {
  try {
    return cleanPath(new URL(address));
  } catch {
    return undefined;
  }
}

export async function processHit(raw: unknown, ctx: HitContext): Promise<HitResult> {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'invalid' };
  const sent = raw as TrackPayload;
  if (typeof sent.s !== 'string' || typeof sent.u !== 'string' || !HIT_TYPES.has(sent.t))
    return { ok: false, reason: 'invalid' };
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
  if (!hostAllowed(site, url.hostname)) return { ok: false, reason: 'host', site, page: url.href };
  const path = cleanPath(url);
  if (excluded(site, path, ctx.ip)) return { ok: false, reason: 'excluded' };

  const bot = detectBot(ctx.ua);
  if (bot.isBot) {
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
  if (!(await watched(site, p.t, url.hostname, path, visitorId))) return { ok: false, reason: 'unwatched' };
  const ua = parseUA(ctx.ua, num(p.w, 20000));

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
      billable: false,
      leaving: 0,
      fingerprint: '',
    };
  }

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
  let decided: { input: TrafficInput; traffic: Traffic } | null = null;
  const open = p.t === 'pageview' ? sessions.peek(key, ctx.now) : null;
  if (open && Number(p.nt) !== 1 && (p.r ? !sameSite(p.r, url.hostname) : url.search)) {
    const { traffic, link } = classify();
    if (arrivedFromElsewhere(traffic, link.link_id, open.attrs)) sessions.end(key);
  }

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
  if (p.t === 'pageview' && site.settings.posthog && typeof p.ph === 'string' && POSTHOG_ID.test(p.ph)) props.ph = p.ph;

  let kind: HitKind = p.t;
  if (p.t === 'identify') {
    const key = site.settings.rec?.key;
    const who = await identityOf(p, key && PUBLIC_KEY_RE.test(key) ? key : null);
    if (!who) return { ok: false, reason: 'invalid' };
    await identify(site.id, visitorId, who, ctx.now);
    sess.attrs.user_id = who.key;
  }

  const hasRevenue = p.t === 'event' && p.rv && isFinite(Number(p.rv.a)) && Number(p.rv.a) !== 0;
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
    billable: kind === 'pageview' || (kind === 'event' && !sentByItself(event.name)),
    leaving: e && (e.x === 1 || e.x === 2) ? e.x : 0,
    fingerprint: p.t === 'pageview' ? str(p.fp, 20) : '',
    arrival:
      sess.isNew && made
        ? arrivalOf({ siteId: site.id, ts: ctx.now, sessionId: sess.id, visitorId }, url, made.input, made.traffic)
        : undefined,
  };
}
