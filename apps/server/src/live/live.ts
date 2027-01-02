import { keyPagesProblem } from '../lib/glob';
import { visitorPosition } from '@ranktape/shared';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import { publicVisitorId, randomId } from '../lib/crypto';
import { anonName } from '../lib/names';
import type { HitOk } from '../ingest/collect';
import { estimateValue, readyModel, valueModel } from './value';
import { isStuck, isUnsure } from '../analytics/verdict';
import { withEarlier, type AskEarlier, type Earlier } from '../analytics/earlier';
import { chTime } from '../db/clickhouse';
import { orElse } from '../lib/fellback';

/**
 * The realtime engine: who is on each site right now, where they are, what they're doing, and what they're
 * probably worth. Feeds the globe, the live feed, the trust widget and alerts.
 *
 * "Online" is precise: the tracker pings every 30 s while the tab is visible and the person is active, and
 * tells us when the tab is hidden or closed.
 *   active = seen in the last 90 s · idle = tab hidden or quiet for 90 s–5 min · gone after 5 min,
 *   or 8 s after the page closed without opening another page on the site. The screens hear of the closing at once.
 */
const ACTIVE_MS = 90_000;
const ONLINE_MS = 5 * 60_000;
const LEAVE_GRACE_MS = 8_000;
/** Somebody whose next page took longer than that to open comes back as who they were, not as somebody new. */
const BACK_MS = 30 * 60_000;
const FEED_SIZE = 200;
/** People kept for a possible return, per website: a rush of thousands never fills the memory. */
const LEFT_SIZE = 500;

type FeedKind = 'arrive' | 'page' | 'event' | 'revenue' | 'click' | 'rage' | 'dead' | 'hesitate' | 'error' | 'identify';

export interface LiveVisitor {
  /** public id (safe to show) */
  id: string;
  name: string;
  animal: string;
  hue: number;
  country: string;
  region: string;
  city: string;
  lat: number | null;
  lon: number | null;
  /** visitor's time zone, when known */
  tz: string;
  device: string;
  browser: string;
  os: string;
  channel: string;
  source: string;
  /** how the source is known (channels.ts). With no source, "reopen": a tab left open, picked up again. */
  via: string;
  /**
   * Someone who arrived with no trail, once traced (a moment after they arrive): what first brought them, or
   * null when this is their first visit. Left out until then, and when we can't tell.
   */
  earlier?: Earlier | null;
  referrer: string;
  campaign: string;
  linkId: string;
  entry: string;
  path: string;
  title: string;
  startedAt: number;
  lastSeen: number;
  pageviews: number;
  events: number;
  /** revenue in this visit */
  revenue: number;
  /** estimated value (site currency) */
  value: number;
  /** buying intent so far, 0–100 */
  intent: number;
  frustrated: boolean;
  hesitating: boolean;
  state: 'active' | 'idle';
  /** the page was closed a moment ago; another one may still be opening */
  leaving: boolean;
  last: { kind: FeedKind; label: string; at: number };
  /** the customer's own user id (identified visitors) */
  userId: string;
}

export interface FeedItem {
  id: string;
  at: number;
  kind: FeedKind;
  /** event name for event/revenue items */
  event?: string;
  visitor: string;
  name: string;
  animal: string;
  hue: number;
  label: string;
  amount?: number;
  currency?: string;
  country: string;
  city: string;
  /** where on the Earth, as exactly as we ever show it (visitorPosition); null: not known */
  lat: number | null;
  lon: number | null;
  source: string;
  path: string;
  /** how the visit arrived, e.g. ai_search */
  channel?: string;
}

interface Entry {
  v: LiveVisitor;
  visitorId: string;
  sessionId: string;
  leavingAt: number | null;
  moneyPage: boolean;
  keyPage: boolean;
  copiedPrice: boolean;
  engagedMs: number;
  /** angry-click bursts, clicks that did nothing, errors, pauses on buttons: judged by the rules in verdict.ts */
  rc: number;
  dc: number;
  er: number;
  hz: number;
  /** arrived with no trail, and already asked about (see traceLive) */
  traced?: boolean;
}

/** A click as it happens, for the live page view. */
export interface LiveClick {
  path: string;
  s: string;
  l: string;
  ex: number;
  ey: number;
  px: number;
  py: number;
  k: string;
  i: number;
  country: string;
  device: string;
  source: string;
  at: number;
}

export interface LiveStats {
  online: number;
  active: number;
  value: number;
  currency: string;
  countries: Array<{ name: string; count: number }>;
  sources: Array<{ name: string; count: number }>;
  devices: Array<{ name: string; count: number }>;
  pages: Array<{ name: string; count: number }>;
  /** tracked-link clicks in the last 30 minutes */
  clicks30m: number;
  /** visitors in the last 30 minutes (including people who already left) */
  visitors30m: number;
}

type Listener = (event: string, data: unknown) => void;

class SiteLive {
  visitors = new Map<string, Entry>();
  feed: FeedItem[] = [];
  listeners = new Set<Listener>();
  dirty = new Set<string>();
  gone: string[] = [];
  /** people who left a moment ago, whole, for when their next page was only slow */
  left = new Map<string, { e: Entry; at: number }>();
  /** recent visitor ids with last-seen time (30 min window), for "visitors in the last 30 min" */
  recent = new Map<string, number>();
  clicks: Array<{ at: number; linkId: string }> = [];
  pushTimer: ReturnType<typeof setTimeout> | null = null;
  traceTimer: ReturnType<typeof setTimeout> | null = null;
  statsAt = 0;
  constructor(public siteId: string) {}
}

const sites = new Map<string, SiteLive>();

function siteLive(siteId: string): SiteLive {
  let s = sites.get(siteId);
  if (!s) sites.set(siteId, (s = new SiteLive(siteId)));
  return s;
}

const DEFAULT_KEY_PAGES =
  /(pricing|plans|checkout|cart|buy|signup|sign-up|register|subscribe|order|pay|upgrade|trial)/i;
const keyRes = new Map<string, RegExp>();
function keyPageRe(site: Site): RegExp {
  if (!site.settings.keyPages) return DEFAULT_KEY_PAGES;
  let re = keyRes.get(site.settings.keyPages);
  if (!re) {
    try {
      re = keyPagesProblem(site.settings.keyPages) ? DEFAULT_KEY_PAGES : new RegExp(site.settings.keyPages, 'i');
    } catch {
      re = DEFAULT_KEY_PAGES;
    }
    if (keyRes.size > 5000) keyRes.clear();
    keyRes.set(site.settings.keyPages, re);
  }
  return re;
}

function intentOf(e: Entry, now: number): number {
  if (e.v.revenue > 0) return 100;
  // A minute here only counts while they're really here: not while the page waits in a background tab.
  const minutes = (now - e.v.startedAt) / 60_000;
  return Math.min(
    100,
    (e.keyPage ? 35 : 0) +
      (e.moneyPage ? 15 : 0) +
      ((minutes >= 1 && e.v.state === 'active') || e.engagedMs > 60_000 ? 15 : 0) +
      (e.v.pageviews >= 3 ? 15 : 0) +
      (e.copiedPrice ? 10 : 0) +
      (e.v.hesitating ? 10 : 0),
  );
}

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: n % 1 ? 2 : 0 }).format(
      n,
    );
  } catch {
    return `${n} ${currency}`;
  }
}

function pushFeed(s: SiteLive, item: Omit<FeedItem, 'id'>): FeedItem {
  const full = { id: randomId(10), ...item };
  s.feed.push(full);
  if (s.feed.length > FEED_SIZE) s.feed.splice(0, s.feed.length - FEED_SIZE);
  for (const l of s.listeners) l('feed', [full]);
  return full;
}

function feedFor(
  e: Entry,
  kind: FeedKind,
  label: string,
  at: number,
  extra: Partial<FeedItem> = {},
): Omit<FeedItem, 'id'> {
  return {
    at,
    kind,
    visitor: e.v.id,
    name: e.v.name,
    animal: e.v.animal,
    hue: e.v.hue,
    label,
    country: e.v.country,
    city: e.v.city,
    lat: e.v.lat,
    lon: e.v.lon,
    source: e.v.source,
    path: e.v.path,
    channel: e.v.channel,
    ...extra,
  };
}

/** Websites with a hit since somebody last asked (robots/keepout.ts looks at their visits together). */
let visited = new Set<string>();
export function visitedSince(): Set<string> {
  const had = visited;
  visited = new Set();
  return had;
}
/** The visits that are open right now. */
export const onlineSessions = (siteId: string): Set<string> =>
  new Set([...(sites.get(siteId)?.visitors.values() ?? [])].map((e) => e.sessionId));
/** Visitors who turned out to be one robot: gone from the live view, its feed and its last half hour. */
export function forgetVisitors(siteId: string, visitorIds: string[]): void {
  const s = sites.get(siteId);
  if (!s) return;
  const ids = new Set(visitorIds.map(publicVisitorId));
  for (const id of visitorIds) {
    s.recent.delete(id);
    s.left.delete(id);
    const e = s.visitors.get(id);
    if (!e) continue;
    s.visitors.delete(id);
    s.dirty.delete(id);
    s.gone.push(e.v.id);
  }
  s.feed = s.feed.filter((f) => !ids.has(f.visitor));
  pushSoon(s);
}

/** Called for every accepted tracker hit. */
export function onHit(h: HitOk, now = Date.now()): void {
  const s = siteLive(h.site.id);
  visited.add(h.site.id);
  s.recent.set(h.visitorId, now);
  let e = s.visitors.get(h.visitorId);
  const back = e ? undefined : s.left.get(h.visitorId)?.e;
  s.left.delete(h.visitorId);
  if (back && back.sessionId === h.session.id) s.visitors.set(h.visitorId, (e = back));
  const isNewVisit = !e || e.sessionId !== h.session.id;
  if (!e || isNewVisit) {
    const n = anonName(h.visitorId);
    const pos = visitorPosition(h.geo.country, h.geo.lat, h.geo.lon);
    e = {
      v: {
        id: publicVisitorId(h.visitorId),
        name: n.name,
        animal: n.animal,
        hue: n.hue,
        country: h.geo.country,
        region: h.geo.region,
        city: h.geo.city,
        lat: pos?.[0] ?? null,
        lon: pos?.[1] ?? null,
        tz: h.geo.tz,
        device: h.ua.device,
        browser: h.ua.browser,
        os: h.ua.os,
        channel: h.attrs.channel,
        source: h.attrs.source,
        via: h.attrs.via,
        referrer: h.attrs.referrer_host,
        campaign: h.attrs.utm_campaign,
        linkId: h.attrs.link_id,
        entry: h.attrs.entry_path,
        path: h.path,
        title: h.title,
        startedAt: h.session.started,
        lastSeen: now,
        pageviews: 0,
        events: 0,
        revenue: 0,
        value: 0,
        intent: 0,
        frustrated: false,
        hesitating: false,
        state: 'active',
        leaving: false,
        last: { kind: 'arrive', label: h.path, at: now },
        userId: h.attrs.user_id,
      },
      visitorId: h.visitorId,
      sessionId: h.session.id,
      leavingAt: null,
      moneyPage: false,
      keyPage: false,
      copiedPrice: false,
      engagedMs: 0,
      rc: 0,
      dc: 0,
      er: 0,
      hz: 0,
    };
    s.visitors.set(h.visitorId, e);
    if (noTrail(e) && s.listeners.size) traceSoon(s, h.site);
  }
  const v = e.v;
  v.lastSeen = now;
  e.leavingAt = null;
  v.leaving = false;
  v.userId = h.attrs.user_id || v.userId;
  // Worked out only for a site someone is watching (or that asked: live/routes.ts, the AI tool); a model from
  // before is still used. A visit's value only shows on the live screen.
  const model = s.listeners.size ? valueModel(h.site) : readyModel(h.site);

  switch (h.kind) {
    case 'pageview': {
      v.pageviews++;
      v.path = h.path;
      v.title = h.title || v.title;
      v.state = 'active';
      if (keyPageRe(h.site).test(h.path)) {
        e.keyPage = true;
        v.hesitating = isUnsure({ hz: e.hz, key_pv: 1 });
      }
      if (model.moneyPages.includes(h.path)) e.moneyPage = true;
      const first = v.pageviews === 1 && (isNewVisit || h.session.isNew);
      const label = first ? h.path : h.title || h.path;
      v.last = { kind: first ? 'arrive' : 'page', label, at: now };
      pushFeed(s, feedFor(e, first ? 'arrive' : 'page', label, now));
      break;
    }
    case 'event':
    case 'revenue': {
      v.events++;
      const name = h.event?.name || 'Event';
      if (h.kind === 'revenue' && h.event) {
        v.revenue = Math.round((v.revenue + h.event.revenue) * 100) / 100;
        const label = `${name} · ${money(h.event.revenue, h.event.currency || h.site.currency)}`;
        v.last = { kind: 'revenue', label, at: now };
        pushFeed(
          s,
          feedFor(e, 'revenue', label, now, {
            amount: h.event.revenue,
            currency: h.event.currency || h.site.currency,
            event: name,
          }),
        );
      } else if (!name.startsWith('Outbound Link')) {
        v.last = { kind: 'event', label: name, at: now };
        pushFeed(s, feedFor(e, 'event', name, now, { event: name }));
      }
      break;
    }
    case 'identify':
      pushFeed(s, feedFor(e, 'identify', 'signed in', now));
      break;
    case 'engagement': {
      e.engagedMs += h.event?.engaged_ms ?? 0;
      for (const sig of h.signals) {
        if (sig.kind === 'copy' && sig.label === 'price') e.copiedPrice = true;
        if (sig.kind === 'rage' || sig.kind === 'dead' || sig.kind === 'error') {
          e[sig.kind === 'rage' ? 'rc' : sig.kind === 'dead' ? 'dc' : 'er']++;
          v.frustrated = isStuck(e);
          const on = sig.label || sig.selector;
          const label =
            sig.kind === 'error'
              ? 'hit an error'
              : sig.kind === 'rage'
                ? `kept pressing ${on}`.trim()
                : `pressed ${on}, nothing happened`;
          pushFeed(s, feedFor(e, sig.kind, label, now));
        }
        if (sig.kind === 'hesitate') {
          e.hz++;
          v.hesitating = isUnsure({ hz: e.hz, key_pv: e.keyPage ? 1 : 0 });
          pushFeed(s, feedFor(e, 'hesitate', `hesitated on ${sig.label || sig.selector}`, now));
        }
      }
      if (h.leaving === 2) {
        e.leavingAt = now;
        v.leaving = true;
      } else if (h.leaving === 1) v.state = 'idle';
      break;
    }
    case 'ping':
      v.state = 'active';
      break;
    case 'clicks': {
      v.state = 'active';
      v.path = h.path;
      if (s.listeners.size && h.clicks.length) {
        const out: LiveClick[] = h.clicks.map((c) => ({
          path: c.path,
          s: c.selector,
          l: c.label,
          ex: c.ex,
          ey: c.ey,
          px: c.px,
          py: c.py,
          k: c.kind,
          i: c.interactive,
          country: c.country,
          device: c.device,
          source: c.source,
          at: now,
        }));
        for (const l of s.listeners) l('clicks', out);
      }
      break;
    }
  }
  v.intent = intentOf(e, now);
  v.value = estimateValue(model, {
    channel: v.channel,
    pageviews: v.pageviews,
    moneyPage: e.moneyPage,
    revenue: v.revenue,
  });
  s.dirty.add(h.visitorId);
  pushSoon(s);
}

// people with no trail, traced back

/** Arrivals close together are asked about in one go, once their first page view has reached the database. */
const TRACE_WAIT_MS = 1500;
const SAVED_AFTER_MS = 1000;

const noTrail = (e: Entry) => e.v.channel === 'direct' && !e.v.linkId;

function traceSoon(s: SiteLive, site: Site): void {
  if (s.traceTimer) return;
  s.traceTimer = setTimeout(() => {
    s.traceTimer = null;
    void traceLive(site).catch(orElse(undefined, '[live] tracing where people came from', site.domain));
  }, TRACE_WAIT_MS);
  s.traceTimer.unref?.();
}

/**
 * Someone who arrives with no trail is often not new. What first brought them is looked up
 * (analytics/earlier.ts) and sent to the screens that are open, so the live view says "came back, first from
 * Google" and not just "Direct". Asked once per visit, and only while somebody is looking: when a live screen
 * opens, and as people arrive while one is open.
 */
export async function traceLive(site: Site, ask?: AskEarlier, now = Date.now()): Promise<void> {
  const s = sites.get(site.id);
  if (!s) return;
  const open = [...s.visitors.values()].filter((e) => !e.traced && noTrail(e));
  const ready = open.filter((e) => now - e.v.startedAt >= SAVED_AFTER_MS);
  // Too new to be in the database yet: looked at again in a moment.
  if (ready.length < open.length) traceSoon(s, site);
  if (!ready.length) return;
  for (const e of ready) e.traced = true;
  const asked: Array<{
    session_id: string;
    visitor_id: string;
    channel: string;
    link_id: string;
    started: string;
    earlier?: Earlier | null;
  }> = ready.map((e) => ({
    session_id: e.sessionId,
    visitor_id: e.visitorId,
    channel: e.v.channel,
    link_id: e.v.linkId,
    started: chTime(e.v.startedAt),
  }));
  const traced = await withEarlier(site, asked, now, now + 1, ask, now);
  traced.forEach((t, i) => {
    const e = ready[i]!;
    // Gone, or on a new visit, while we were asking.
    if (!('earlier' in t) || s.visitors.get(e.visitorId) !== e) return;
    e.v.earlier = t.earlier;
    s.dirty.add(e.visitorId);
  });
  pushSoon(s);
}

/** A click on a tracked link (from the redirect). */
export function onLinkClick(
  site: Site,
  info: {
    linkId: string;
    label: string;
    platform: string;
    country: string;
    city: string;
    lat?: number;
    lon?: number;
    at: number;
  },
): void {
  const s = siteLive(site.id);
  s.clicks.push({ at: info.at, linkId: info.linkId });
  const pos = visitorPosition(info.country, info.lat, info.lon);
  pushFeed(s, {
    at: info.at,
    kind: 'click',
    visitor: '',
    name: 'Someone',
    animal: '',
    hue: 210,
    label: `clicked your ${info.platform ? info.platform + ' ' : ''}link “${info.label}”`,
    country: info.country,
    city: info.city,
    lat: pos?.[0] ?? null,
    lon: pos?.[1] ?? null,
    source: info.platform,
    path: '',
  });
}

/** Revenue reported by a payment webhook (server side). Shows the buyer if they're still online. */
export function onServerRevenue(
  site: Site,
  info: {
    visitorId: string | null;
    amount: number;
    currency: string;
    label: string;
    source: string;
    country: string;
    at: number;
    event?: string;
  },
): void {
  const s = siteLive(site.id);
  const e = info.visitorId ? s.visitors.get(info.visitorId) : undefined;
  if (e) {
    e.v.revenue = Math.round((e.v.revenue + info.amount) * 100) / 100;
    e.v.value = e.v.revenue;
    e.v.intent = 100;
    e.v.last = { kind: 'revenue', label: `${info.label} · ${money(info.amount, info.currency)}`, at: info.at };
    s.dirty.add(e.visitorId);
    pushSoon(s);
    pushFeed(
      s,
      feedFor(e, 'revenue', e.v.last.label, info.at, {
        amount: info.amount,
        currency: info.currency,
        event: info.event ?? info.label,
      }),
    );
  } else {
    const n = info.visitorId ? anonName(info.visitorId) : { name: 'A customer', animal: '', hue: 140 };
    pushFeed(s, {
      at: info.at,
      kind: 'revenue',
      visitor: info.visitorId ? publicVisitorId(info.visitorId) : '',
      name: n.name,
      animal: n.animal,
      hue: n.hue,
      label: `${info.label} · ${money(info.amount, info.currency)}`,
      event: info.event ?? info.label,
      amount: info.amount,
      currency: info.currency,
      country: info.country,
      city: '',
      lat: null,
      lon: null,
      source: info.source,
      path: '',
    });
  }
}

// reading

function top(items: string[], n = 8): Array<{ name: string; count: number }> {
  const m = new Map<string, number>();
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
  return [...m]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);
}

export function stats(siteId: string, now = Date.now()): LiveStats {
  const s = siteLive(siteId);
  const site = getSite(siteId);
  const vs = [...s.visitors.values()].map((e) => e.v);
  const cutoff = now - 30 * 60_000;
  let visitors30m = 0;
  for (const t of s.recent.values()) if (t >= cutoff) visitors30m++;
  return {
    online: vs.length,
    active: vs.filter((v) => v.state === 'active').length,
    value: Math.round(vs.reduce((a, v) => a + v.value, 0) * 100) / 100,
    currency: site?.currency ?? 'USD',
    countries: top(vs.map((v) => v.country || '??')),
    sources: top(vs.map((v) => v.source || 'Direct')),
    devices: top(vs.map((v) => v.device)),
    pages: top(vs.map((v) => v.path)),
    clicks30m: s.clicks.filter((c) => c.at >= cutoff).length,
    visitors30m,
  };
}

/**
 * The visit behind a face on the live Earth, for the team's own screens: the public id never shows the real
 * one.
 */
export function liveVisitOf(
  siteId: string,
  publicId: string,
): { sessionId: string; startedAt: number; path: string } | null {
  for (const e of siteLive(siteId).visitors.values())
    if (e.v.id === publicId) return { sessionId: e.sessionId, startedAt: e.v.startedAt, path: e.v.path };
  return null;
}

export function snapshot(siteId: string, opts: { feed?: number } = {}) {
  const s = siteLive(siteId);
  return {
    at: Date.now(),
    visitors: [...s.visitors.values()].map((e) => e.v).sort((a, b) => b.lastSeen - a.lastSeen),
    feed: s.feed.slice(-(opts.feed ?? 50)).reverse(),
    stats: stats(siteId),
  };
}

/** Up to n avatar colors of people online (no identifying data), for the widget. */
export function onlineHues(siteId: string, n = 5): number[] {
  return [...siteLive(siteId).visitors.values()].slice(-n).map((e) => e.v.hue);
}

/** Where people online are right now, for RankTape Earth on a customer's website. */
export function onlinePlaces(siteId: string): Array<{ lat: number; lon: number }> {
  const out: Array<{ lat: number; lon: number }> = [];
  for (const e of siteLive(siteId).visitors.values()) {
    if (e.v.lat !== null && e.v.lon !== null && (e.v.lat !== 0 || e.v.lon !== 0))
      out.push({ lat: e.v.lat, lon: e.v.lon });
  }
  return out;
}

/** People currently on a given path (for the "N people viewing this page" widget). */
export function onlineOnPath(siteId: string, path: string): number {
  let n = 0;
  for (const e of siteLive(siteId).visitors.values()) if (e.v.path === path) n++;
  return n;
}

export function recentFeed(siteId: string, kinds: FeedKind[], sinceMs: number, now = Date.now()): FeedItem[] {
  const set = new Set(kinds);
  return siteLive(siteId).feed.filter((f) => set.has(f.kind) && f.at >= now - sinceMs);
}

export function clicksSince(siteId: string, linkId: string, sinceMs: number, now = Date.now()): number[] {
  return siteLive(siteId)
    .clicks.filter((c) => c.linkId === linkId && c.at >= now - sinceMs)
    .map((c) => c.at);
}

export function subscribe(siteId: string, l: Listener): () => void {
  const s = siteLive(siteId);
  s.listeners.add(l);
  return () => s.listeners.delete(l);
}

/** Send something to everyone watching this site right now (the Grow tab's live agent room, for one). */
export function publish(siteId: string, event: string, data: unknown): void {
  const s = sites.get(siteId);
  if (!s) return;
  for (const l of s.listeners) l(event, data);
}

export function listenerCount(): number {
  let n = 0;
  for (const s of sites.values()) n += s.listeners.size;
  return n;
}

// the clock: states, departures, pushes

/** A few visits close together go out as one message. */
const PUSH_WAIT_MS = 100;
/** Counting everyone is the costly part of a message, so a busy site gets the totals once a second. */
const STATS_GAP_MS = 1000;

function pushSoon(s: SiteLive): void {
  if (s.pushTimer || !s.listeners.size) return;
  s.pushTimer = setTimeout(() => {
    s.pushTimer = null;
    pushChanges(s, Date.now());
  }, PUSH_WAIT_MS);
}

function pushChanges(s: SiteLive, now: number): void {
  if (s.listeners.size && (s.dirty.size || s.gone.length)) {
    const upserts = [...s.dirty].map((id) => s.visitors.get(id)?.v).filter(Boolean);
    const totals = now - s.statsAt >= STATS_GAP_MS ? stats(s.siteId, now) : null;
    if (totals) s.statsAt = now;
    for (const l of s.listeners) {
      if (upserts.length) l('visitors', upserts);
      if (s.gone.length) l('gone', s.gone);
      if (totals) l('stats', totals);
    }
  }
  s.dirty.clear();
  s.gone = [];
}

export function tick(now = Date.now()): void {
  for (const s of sites.values()) {
    for (const [id, e] of s.visitors) {
      const quiet = now - e.v.lastSeen;
      if ((e.leavingAt && now - e.leavingAt > LEAVE_GRACE_MS) || quiet > ONLINE_MS) {
        s.visitors.delete(id);
        s.dirty.delete(id);
        s.gone.push(e.v.id);
        s.left.set(id, { e, at: now });
      } else if (quiet > ACTIVE_MS && e.v.state === 'active') {
        e.v.state = 'idle';
        s.dirty.add(id);
      }
    }
    pushChanges(s, now);
    // Forget old history.
    const cutoff = now - 30 * 60_000;
    if (s.clicks.length && s.clicks[0]!.at < now - 60 * 60_000)
      s.clicks = s.clicks.filter((c) => c.at >= now - 60 * 60_000);
    for (const [id, t] of s.recent) if (t < cutoff) s.recent.delete(id);
    // In the order they left: the first one that is recent ends the look.
    for (const [id, x] of s.left) {
      if (x.at > now - BACK_MS && s.left.size <= LEFT_SIZE) break;
      s.left.delete(id);
    }
  }
}

function broadcastStats(): void {
  for (const s of sites.values()) {
    if (!s.listeners.size) continue;
    const st = stats(s.siteId);
    for (const l of s.listeners) l('stats', st);
  }
}

export function startLive({ save = true }: { save?: boolean } = {}): () => void {
  const a = setInterval(() => tick(), 1000);
  const b = setInterval(() => broadcastStats(), 5000);
  const c = save
    ? setInterval(
        () => void saveLive().catch((e) => console.error('[live] save failed:', (e as Error).message)),
        60_000,
      )
    : undefined;
  return async () => {
    clearInterval(a);
    clearInterval(b);
    clearInterval(c);
    if (save) await saveLive();
  };
}

// survive restarts

export async function saveLive(now = Date.now()): Promise<void> {
  const data: Record<string, { visitors: Entry[]; feed: FeedItem[]; clicks: SiteLive['clicks'] }> = {};
  for (const s of sites.values()) {
    if (!s.visitors.size && !s.feed.length) continue;
    data[s.siteId] = { visitors: [...s.visitors.values()], feed: s.feed.slice(-100), clicks: s.clicks };
  }
  await kvSet('live', { at: now, data });
}

export async function restoreLive(now = Date.now()): Promise<number> {
  const saved = await kvGet<{
    at: number;
    data: Record<string, { visitors: Entry[]; feed: FeedItem[]; clicks: SiteLive['clicks'] }>;
  }>('live');
  if (!saved || now - saved.at > ONLINE_MS) return 0;
  let n = 0;
  for (const [siteId, d] of Object.entries(saved.data)) {
    const s = siteLive(siteId);
    for (const e of d.visitors) {
      if (now - e.v.lastSeen < ONLINE_MS) {
        // Saved by an older release, before the counts were kept.
        s.visitors.set(e.visitorId, {
          ...e,
          v: { ...e.v, via: e.v.via ?? '', leaving: e.v.leaving ?? false },
          rc: e.rc ?? 0,
          dc: e.dc ?? 0,
          er: e.er ?? 0,
          hz: e.hz ?? 0,
        });
        n++;
      }
    }
    s.feed = d.feed;
    s.clicks = d.clicks ?? [];
  }
  return n;
}

/** For tests. */
/** A deleted site: its visitors, feed and listeners go now, and the next saved snapshot no longer has them. */
export function forgetLive(siteId: string): void {
  sites.delete(siteId);
}
