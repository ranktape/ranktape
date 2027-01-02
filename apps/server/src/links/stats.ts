import type { Site } from '../db/app';
import { OPENED_PAGE } from '../analytics/counted';
import { EVENTS, LINK_CLICKS, chTime, query } from '../db/clickhouse';
import { bucketKeys, type Period } from '../api/period';
import { freshAnswer } from '../api/fresh';
import { countedBefore, firstVisitAt, keyPageRe } from '../api/stats';
import { clicksSince } from '../live/live';
import { listLinks, shortUrl, type Link } from './store';
import { NET_REVENUE } from '../analytics/money';

/**
 * Link analytics, from the first click to the last dollar: clicks (people) · previews (bots) · QR scans ·
 * visits · engaged visits · signups · revenue, and "lost clicks": people who clicked but never loaded the
 * page (slow page, ad blockers, bounced).
 */
interface LinkTotals {
  link_id: string;
  clicks: number;
  uniques: number;
  previews: number;
  scans: number;
  sessions: number;
  engaged: number;
  conversions: number;
  revenue: number;
  matched_clicks: number;
  first_click: string | null;
  last_click: string | null;
}

function range(site: Site, p: Period) {
  return { site: site.id, from: chTime(p.from), to: chTime(p.to) };
}
const RANGE = "site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}";

async function totals(site: Site, p: Period, linkIds?: string[]): Promise<Map<string, LinkTotals>> {
  const params: Record<string, unknown> = { ...range(site, p), ids: linkIds ?? [] };
  const only = linkIds ? ' AND link_id IN {ids:Array(String)}' : '';
  const [clicks, visits] = await Promise.all([
    query<{
      link_id: string;
      clicks: number;
      uniques: number;
      previews: number;
      scans: number;
      first_click: string;
      last_click: string;
    }>(
      `SELECT link_id, countIf(bot = 0) AS clicks, uniqIf(visitor_hash, bot = 0) AS uniques, countIf(bot = 1) AS previews,
              countIf(qr = 1 AND bot = 0) AS scans, toString(minIf(ts, bot = 0)) AS first_click, toString(maxIf(ts, bot = 0)) AS last_click
       FROM ${LINK_CLICKS} WHERE ${RANGE}${only} GROUP BY link_id`,
      params,
    ),
    query<{
      link_id: string;
      sessions: number;
      engaged: number;
      conversions: number;
      revenue: number;
      matched_clicks: number;
    }>(
      `SELECT link_id, countIf(pv > 0) AS sessions, countIf(pv >= 2 OR ms >= 10000) AS engaged, countIf(conv > 0) AS conversions,
              round(sum(rev), 2) AS revenue, uniqIf(click_id, click_id != '') AS matched_clicks
       FROM (SELECT session_id, any(link_id) AS link_id, any(click_id) AS click_id, countIf(type = 'pageview') AS pv,
                    sumIf(engaged_ms, type = 'engagement') AS ms, countIf(type IN ('event', 'revenue') AND name NOT LIKE 'Outbound%' AND revenue >= 0 AND props['kind'] != 'renewal') AS conv,
                    ${NET_REVENUE} AS rev
             FROM ${EVENTS} WHERE ${RANGE} AND link_id != ''${only} GROUP BY session_id)
       GROUP BY link_id`,
      params,
    ),
  ]);
  const out = new Map<string, LinkTotals>();
  const base = (id: string): LinkTotals => ({
    link_id: id,
    clicks: 0,
    uniques: 0,
    previews: 0,
    scans: 0,
    sessions: 0,
    engaged: 0,
    conversions: 0,
    revenue: 0,
    matched_clicks: 0,
    first_click: null,
    last_click: null,
  });
  for (const r of clicks) {
    const t = base(r.link_id);
    Object.assign(t, r);
    if (!r.clicks) t.first_click = t.last_click = null;
    out.set(r.link_id, t);
  }
  for (const r of visits) out.set(r.link_id, Object.assign(out.get(r.link_id) ?? base(r.link_id), r));
  return out;
}

function derived(l: Link, t: LinkTotals | undefined) {
  const x = t ?? {
    clicks: 0,
    uniques: 0,
    previews: 0,
    scans: 0,
    sessions: 0,
    engaged: 0,
    conversions: 0,
    revenue: 0,
    matched_clicks: 0,
    first_click: null,
    last_click: null,
  };
  // Lost clicks only make sense when people used the short link (click ids).
  const lost = x.clicks > 0 ? Math.max(0, x.clicks - x.matched_clicks) : 0;
  return {
    ...x,
    lost,
    lost_pct: x.clicks ? Math.round((lost / x.clicks) * 1000) / 10 : 0,
    conversion_rate: x.sessions ? Math.round((x.conversions / x.sessions) * 1000) / 10 : 0,
    revenue_per_click: x.clicks
      ? Math.round((x.revenue / x.clicks) * 100) / 100
      : x.sessions
        ? Math.round((x.revenue / x.sessions) * 100) / 100
        : 0,
    live_clicks_30m: clicksSince(l.site_id, l.id, 30 * 60_000).length,
  };
}

/**
 * Every link and its numbers. `held`: and how many visits it brought in the days these are held against
 * (null: nobody was counting yet).
 */
export async function linkList(site: Site, p: Period, opts: { archived?: boolean; held?: boolean } = {}) {
  const links = listLinks(site.id, opts);
  const held = Boolean(opts.held) && countedBefore(await firstVisitAt(site), p);
  // The list asks again every 15 seconds for the newest clicks. The days before them don't change.
  const then = held
    ? freshAnswer(
        site.id,
        `links-before|${p.key}|${Math.floor(p.prevFrom.getTime() / 600_000)}`,
        async () =>
          [...(await totals(site, { ...p, from: p.prevFrom, to: p.prevTo })).values()].map(
            (t) => [t.link_id, t.sessions] as const,
          ),
        10 * 60_000,
      )
    : null;
  const [t, was] = await Promise.all([totals(site, p), then]);
  const before = was && new Map(was);
  return links.map((l) => ({
    ...l,
    short_url: shortUrl(l),
    stats: { ...derived(l, t.get(l.id)), ...(opts.held ? { before: before && (before.get(l.id) ?? 0) } : {}) },
  }));
}

export async function linkDetail(site: Site, link: Link, p: Period) {
  const params: Record<string, unknown> = { ...range(site, p), link: link.id, keyRe: keyPageRe(site) };
  const tz = `'${p.tz.replace(/[^A-Za-z0-9_/+-]/g, '')}'`;
  const bucket =
    p.interval === 'hour'
      ? `formatDateTime(toStartOfHour(ts, ${tz}), '%Y-%m-%d %H:00')`
      : `toString(toDate(ts, ${tz}))`;
  const [t, clickSeries, visitSeries, countries, devices, referrers, landing, events, behavior, variants, previews] =
    await Promise.all([
      totals(site, p, [link.id]),
      query<{ bucket: string; clicks: number }>(
        `SELECT ${bucket} AS bucket, countIf(bot = 0) AS clicks FROM ${LINK_CLICKS} WHERE ${RANGE} AND link_id = {link:String} GROUP BY bucket`,
        params,
      ),
      query<{ bucket: string; sessions: number; revenue: number }>(
        `SELECT ${bucket} AS bucket, uniqIf(session_id, ${OPENED_PAGE}) AS sessions, round(${NET_REVENUE}, 2) AS revenue
       FROM ${EVENTS} WHERE ${RANGE} AND link_id = {link:String} GROUP BY bucket`,
        params,
      ),
      query<{ name: string; clicks: number }>(
        `SELECT country AS name, count() AS clicks FROM ${LINK_CLICKS} WHERE ${RANGE} AND link_id = {link:String} AND bot = 0 GROUP BY country ORDER BY clicks DESC LIMIT 15`,
        params,
      ),
      query<{ name: string; clicks: number }>(
        `SELECT concat(device, ' · ', os) AS name, count() AS clicks FROM ${LINK_CLICKS} WHERE ${RANGE} AND link_id = {link:String} AND bot = 0
       GROUP BY name ORDER BY clicks DESC LIMIT 10`,
        params,
      ),
      query<{ name: string; clicks: number }>(
        `SELECT if(referrer_host = '', '(app or direct)', referrer_host) AS name, count() AS clicks FROM ${LINK_CLICKS}
       WHERE ${RANGE} AND link_id = {link:String} AND bot = 0 GROUP BY name ORDER BY clicks DESC LIMIT 10`,
        params,
      ),
      query<{ name: string; sessions: number; revenue: number }>(
        `SELECT entry_path AS name, uniqIf(session_id, ${OPENED_PAGE}) AS sessions, round(${NET_REVENUE}, 2) AS revenue
       FROM ${EVENTS} WHERE ${RANGE} AND link_id = {link:String} GROUP BY entry_path ORDER BY sessions DESC LIMIT 10`,
        params,
      ),
      query<{ name: string; count: number; sessions: number }>(
        `SELECT name, count() AS count, uniqIf(session_id, session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${RANGE} AND link_id = {link:String} AND ${OPENED_PAGE})) AS sessions FROM ${EVENTS}
       WHERE ${RANGE} AND link_id = {link:String} AND type IN ('event', 'revenue') AND name NOT LIKE 'Outbound%' GROUP BY name ORDER BY sessions DESC LIMIT 10`,
        params,
      ),
      query<{
        sessions: number;
        avg_pages: number;
        avg_time_s: number;
        bounce_rate: number;
        high_intent_pct: number;
        frustrated_pct: number;
        scroll: number;
      }>(
        `SELECT count() AS sessions, round(avg(pv), 1) AS avg_pages, round(avg(ms) / 1000) AS avg_time_s,
              round(countIf(pv <= 1 AND ms < 10000) / greatest(count(), 1) * 100, 1) AS bounce_rate,
              round(countIf(key_pv > 0 OR rev > 0) / greatest(count(), 1) * 100, 1) AS high_intent_pct,
              round(countIf(rc + dc + er > 0) / greatest(count(), 1) * 100, 1) AS frustrated_pct, round(avg(sc)) AS scroll
       FROM (SELECT session_id, countIf(type = 'pageview') AS pv, sumIf(engaged_ms, type = 'engagement') AS ms,
                    countIf(type = 'pageview' AND match(path, {keyRe:String})) AS key_pv, ${NET_REVENUE} AS rev,
                    sum(rage_clicks) AS rc, sum(dead_clicks) AS dc, sum(errors) AS er, max(scroll_pct) AS sc
             FROM ${EVENTS} WHERE ${RANGE} AND link_id = {link:String} GROUP BY session_id HAVING pv > 0)`,
        params,
      ),
      link.variants.length
        ? query<{ variant: string; clicks: number; sessions: number; revenue: number }>(
            `SELECT c.variant AS variant, count() AS clicks, uniqIf(e.session_id, e.session_id != '') AS sessions, round(sum(e.rev), 2) AS revenue
           FROM (SELECT click_id, variant FROM ${LINK_CLICKS} WHERE ${RANGE} AND link_id = {link:String} AND bot = 0) AS c
           LEFT JOIN (SELECT click_id, any(session_id) AS session_id, ${NET_REVENUE} AS rev
                      FROM ${EVENTS} WHERE ${RANGE} AND link_id = {link:String} AND click_id != '' GROUP BY click_id) AS e USING click_id
           GROUP BY c.variant ORDER BY c.variant`,
            params,
          )
        : Promise.resolve([]),
      query<{ name: string; count: number }>(
        `SELECT bot_name AS name, count() AS count FROM ${LINK_CLICKS} WHERE ${RANGE} AND link_id = {link:String} AND bot = 1 GROUP BY bot_name ORDER BY count DESC`,
        params,
      ),
    ]);
  const cs = new Map(clickSeries.map((r) => [r.bucket, r.clicks]));
  const vs = new Map(visitSeries.map((r) => [r.bucket, r]));
  // Live: clicks per minute over the last 30 minutes.
  const now = Date.now();
  const perMinute = Array.from({ length: 30 }, () => 0);
  for (const at of clicksSince(site.id, link.id, 30 * 60_000, now)) {
    const i = 29 - Math.floor((now - at) / 60_000);
    if (i >= 0 && i < 30) perMinute[i]!++;
  }
  return {
    link: { ...link, short_url: shortUrl(link) },
    stats: derived(link, t.get(link.id)),
    series: bucketKeys(p).map((k) => ({
      bucket: k,
      clicks: cs.get(k) ?? 0,
      sessions: vs.get(k)?.sessions ?? 0,
      revenue: vs.get(k)?.revenue ?? 0,
    })),
    live: { per_minute: perMinute },
    countries,
    devices,
    referrers,
    landing,
    events,
    behavior: behavior[0] ?? null,
    variants,
    previews,
  };
}
