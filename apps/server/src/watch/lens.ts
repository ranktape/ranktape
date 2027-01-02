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

/**
 * The Owner Lens: the owner opens their own live website from Watch, and our script already on the page draws
 * on it what visitors did there: how far they read, where they click, where they leave, which Google searches
 * and AI answers brought them, and the sales that started there.
 *
 * The link carries a short-lived signed token (#rt-lens=…). Every read checks it: signed by us, not past its
 * end, made for this site, and made for someone who is still a member or more of the site's workspace. Normal
 * visitors never get the drawing code: the tracker loads it only when a lens token is in the address and its
 * end hasn't passed, and the drawing code shows nothing until a read with the token has worked.
 */

/**
 * How long a lens link works: long enough to open it and look around, short enough that a copied link is soon
 * dead.
 */
export const LENS_TTL_MS = 10 * 60_000;

/** The dates the lens can show: the same choices as Watch. */
export const LENS_PERIODS = ['today', '7d', '30d'] as const;

const ID = /^[\w-]{1,40}$/;
const signLens = (body: string) => hmac(config.appSecret, `lens|${body}`, 'hex').slice(0, 32);

/** A lens link for one person and one site, ending LENS_TTL_MS from now: `site.user.end.signature`. */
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

/** Who a lens link was made for, or null when it isn't ours, was changed, or has ended. */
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

/**
 * The site a lens link opens, checked again at every read: the link is good, it is for this site (a
 * customer's own tracking address only answers for its own site), the person it was made for may still see
 * more than totals in that workspace, and the workspace isn't paused. null for anything else, and the answer
 * is the same in every case.
 */
export async function lensSite(token: string, onlySite?: string, now = Date.now()): Promise<Site | null> {
  const t = readLensToken(token, now);
  if (!t || (onlySite !== undefined && t.siteId !== onlySite)) return null;
  const site = getSite(t.siteId);
  if (!site || site.id !== t.siteId || !site.team_id) return null;
  const role = await roleIn(site.team_id, t.userId);
  if (!role || ROLE_RANK[role] < ROLE_RANK.member) return null;
  return site;
}

// what the lens shows

interface LensData {
  path: string;
  period: { key: string; from: number; to: number };
  /** the kind of screen the reading, clicks and leaving are for: the same kind as the owner's own */
  device: 'desktop' | 'mobile';
  currency: string;
  /**
   * views of this page on that kind of screen, and how many were the last page of a visit (whyLeave's
   * numbers)
   */
  views: number;
  exits: number;
  reached: number[];
  /** of the views that left the site, how many stopped in each tenth */
  left: number[];
  /** what was clicked, most first (the Watch list's numbers) */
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
  /** people who arrived on this page from a search engine or an AI answer, on any screen, most first */
  came: Array<{ kind: 'search' | 'ai'; name: string; people: number }>;
  /** Google's own numbers for this page; null when Search Console isn't connected */
  searches: PageSearches | null;
  /**
   * visits that started on this page: people, how many bought, and the money that stayed (the landing-page
   * row)
   */
  sales: { people: number; buyers: number; revenue: number };
}

/** People who landed on this page from a search engine or an AI answer, counted like every list (OPENED_PAGE). */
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

/**
 * Where the lens's numbers come from: each is the reader a dashboard screen uses for the same number. Tests
 * put stand-ins here.
 */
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

/**
 * Everything the lens draws for one page. Seven reads of one site at most (five without Search Console), all
 * at once.
 */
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

// the two doors

/**
 * The lens answers the customer's page, wherever it is: the token is the key, nothing else. Never kept by
 * anyone.
 */
const LENS_CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

/**
 * What the lens reads, on our address (/api/lens/:token) or on a customer's own tracking address (onlySite:
 * then only for that site). Refused the same way whatever is wrong, so the answer says nothing about the site
 * or the person.
 */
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
  // The same page, dates and screen asked again within the minute, with no new visit since: worked out once.
  const key = `lens|${path}|${device}|${p.key}|${p.tz}|${p.from.getTime()}|${Math.floor(p.to.getTime() / 60_000)}`;
  return c.json(await freshAnswer(site.id, key, () => lensData(site, p, path, device)), 200, LENS_CORS);
}

/** The address the "Open on your site" button sends the owner to: their page, with the lens token after the #. */
export function lensUrl(base: string, path: string, token: string, period: string): string {
  const origin = new URL(base).origin;
  const asked = new URL(cleanPath(path), origin);
  // cleanPath refuses "//elsewhere", but browsers also read "\" as "/" and drop tabs and line breaks, so a
  // path can still name another website: then the lens opens on the home page.
  const u = asked.origin === origin ? asked : new URL('/', origin);
  const p = (LENS_PERIODS as readonly string[]).includes(period) ? period : '30d';
  return `${u.origin}${u.pathname}#rt-lens=${token}&rt-p=${p}`;
}
