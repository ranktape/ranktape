import { clicksOn } from '@ranktape/shared';
import type { Context } from 'hono';
import { ROLE_RANK, roleIn } from '../auth/accounts';
import { config } from '../config';
import { freshAnswer } from '../api/fresh';
import { resolvePeriod, type Period } from '../api/period';
import { breakdown, scope } from '../api/stats';
import { OPENED_PAGE } from '../analytics/counted';
import { getSite, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { pageSearches, type PageSearches } from '../gsc/gsc';
import { hmac, safeEqual } from '../lib/crypto';
import { clientIp } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { cleanPath, pageClicks, scrollReach, whereTheyLeave, type PageFilters } from './watch';

export const LENS_TTL_MS = 10 * 60_000;

export const LENS_PERIODS = ['today', '7d', '30d'] as const;

const ID = /^[\w-]{1,40}$/;
const signLens = (body: string) => hmac(config.appSecret, `lens|${body}`, 'hex').slice(0, 32);

export function lensToken(
  siteId: string,
  userId: string,
  now = Date.now(),
  ttlMs = LENS_TTL_MS,
): { token: string; expiresAt: number } {
  if (!ID.test(siteId) || !ID.test(userId)) throw new Error('A lens link needs a plain site id and user id.');
  const end = Math.floor((now + ttlMs) / 1000);
  const body = `${siteId}.${userId}.${end.toString(36)}`;
  return { token: `${body}.${signLens(body)}`, expiresAt: end * 1000 };
}

export function readLensToken(
  token: string,
  now = Date.now(),
): { siteId: string; userId: string; expiresAt: number } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [siteId, userId, end, sig] = parts as [string, string, string, string];
  if (!ID.test(siteId) || !ID.test(userId) || !/^[0-9a-z]{1,10}$/.test(end) || !/^[0-9a-f]{32}$/.test(sig)) return null;
  if (!safeEqual(sig, signLens(`${siteId}.${userId}.${end}`))) return null;
  const expiresAt = parseInt(end, 36) * 1000;
  if (!(expiresAt > now)) return null;
  return { siteId, userId, expiresAt };
}

export async function lensSite(token: string, onlySite?: string, now = Date.now()): Promise<Site | null> {
  const t = readLensToken(token, now);
  if (!t || (onlySite !== undefined && t.siteId !== onlySite)) return null;
  const site = getSite(t.siteId);
  if (!site || site.id !== t.siteId || !site.team_id) return null;
  const role = await roleIn(site.team_id, t.userId);
  if (!role || ROLE_RANK[role] < ROLE_RANK.member) return null;
  return site;
}

interface LensData {
  path: string;
  period: { key: string; from: number; to: number };
  device: 'desktop' | 'mobile';
  currency: string;
  views: number;
  exits: number;
  reached: number[];
  left: number[];
  clicks: Array<{
    s: string;
    l: string;
    clicks: number;
    rage: number;
    dead: number;
    ex: number;
    ey: number;
    px: number;
    py: number;
  }>;
  came: Array<{ kind: 'search' | 'ai'; name: string; people: number }>;
  searches: PageSearches | null;
  sales: { people: number; buyers: number; revenue: number };
}

async function cameFrom(site: Site, p: Period, path: string): Promise<LensData['came']> {
  const { where, params } = await scope(site, p.from, p.to, { entry_path: path });
  const rows = await query<{ ch: string; who: string; people: number }>(
    `SELECT channel AS ch, if(channel = 'ai_search', ai_engine, source) AS who, uniqIf(visitor_id, ${OPENED_PAGE}) AS people
     FROM ${EVENTS} WHERE ${where} AND channel IN ('organic_search', 'ai_search')
     GROUP BY ch, who HAVING people > 0 ORDER BY people DESC LIMIT 12`,
    params,
  );
  return rows.map((r) => ({ kind: r.ch === 'ai_search' ? 'ai' : 'search', name: r.who, people: Number(r.people) }));
}

export const lensReads = {
  clicks: async (site: Site, p: Period, path: string, f: PageFilters) =>
    (await pageClicks(site, p, path, f, { points: 0 })).elements,
  reach: scrollReach,
  leave: whereTheyLeave,
  came: cameFrom,
  sales: async (site: Site, p: Period, path: string) =>
    (await breakdown(site, p, { entry_path: path }, 'entry_path', 1))[0],
  searches: (site: Site, p: Period, path: string) => pageSearches(site, p, path, 5),
};

async function lensData(site: Site, p: Period, path: string, device: 'desktop' | 'mobile'): Promise<LensData> {
  const f: PageFilters = { device };
  const [clicks, reached, leave, came, sales, searches] = await Promise.all([
    lensReads.clicks(site, p, path, f),
    lensReads.reach(site, p, path, f),
    lensReads.leave(site, p, path, f),
    lensReads.came(site, p, path),
    lensReads.sales(site, p, path),
    lensReads.searches(site, p, path),
  ]);
  return {
    path,
    period: { key: p.key, from: p.from.getTime(), to: p.to.getTime() },
    device,
    currency: site.currency,
    views: leave.views,
    exits: leave.exits,
    reached,
    left: leave.left,
    clicks: clicks
      .filter((e) => clicksOn(e) > 0)
      .slice(0, 30)
      .map((e) => ({
        s: e.s,
        l: e.l,
        clicks: Number(e.clicks),
        rage: Number(e.rage),
        dead: Number(e.dead),
        ex: Number(e.ex),
        ey: Number(e.ey),
        px: Number(e.px),
        py: Number(e.py),
      })),
    came,
    searches,
    sales: {
      people: Number(sales?.visitors ?? 0),
      buyers: Number(sales?.customers ?? 0),
      revenue: Number(sales?.revenue ?? 0),
    },
  };
}

const LENS_CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

export async function lensAnswer(c: Context, token: string, onlySite?: string): Promise<Response> {
  const site = await lensSite(token, onlySite);
  if (!site)
    return c.json({ error: 'This lens link has ended. Open it again from Watch in RankTape.' }, 403, LENS_CORS);
  if (!limits.viewData.take(`lens:${site.id}:${clientIp(c) || 'x'}`))
    return c.json({ error: 'Slow down.' }, 429, LENS_CORS);
  const q = c.req.query();
  const path = cleanPath(q.path);
  const device = q.device === 'mobile' ? 'mobile' : 'desktop';
  const p = resolvePeriod(
    (LENS_PERIODS as readonly string[]).includes(q.period ?? '') ? q.period : '30d',
    site.timezone,
    new Date(),
  );
  const key = `lens|${path}|${device}|${p.key}|${p.tz}|${p.from.getTime()}|${Math.floor(p.to.getTime() / 60_000)}`;
  return c.json(await freshAnswer(site.id, key, () => lensData(site, p, path, device)), 200, LENS_CORS);
}

export function lensUrl(base: string, path: string, token: string, period: string): string {
  const origin = new URL(base).origin;
  const asked = new URL(cleanPath(path), origin);
  const u = asked.origin === origin ? asked : new URL('/', origin);
  const p = (LENS_PERIODS as readonly string[]).includes(period) ? period : '30d';
  return `${u.origin}${u.pathname}#omh-lens=${token}&omh-p=${p}`;
}
