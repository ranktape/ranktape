import { plainPage } from '@ranktape/engine';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { config } from '../config';
import { asked, freshAnswer } from '../api/fresh';
import { getSite, type Site } from '../db/app';
import { CLICKS, chTime, query } from '../db/clickhouse';
import { HttpError, clientIp } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { resolvePeriod } from '../api/period';
import { addTools, toolArgs } from '../mcp/server';
import { pageCopy, probePage } from './copy';
import {
  RAW_KINDS,
  cleanPath,
  pageClicks,
  rawRows,
  readPageFilters,
  readViewToken,
  scrollReach,
  viewToken,
  watchPages,
  whyLeave,
  type RawKind,
} from './watch';
import { lensAnswer, lensToken, lensUrl } from './lens';

export const watchRoutes = new Hono<AppEnv>();

/** Share links see the numbers but never a live copy of the page. */
function needsAccount(c: Context<AppEnv>) {
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
}

/** The site's own address. */
const siteBase = (site: Site) => (site.domain.endsWith('.local') ? config.demoSiteUrl : `https://${site.domain}`);

/**
 * The page an AI means.
 *
 * The answer names the page the way it was asked for: read back, an address made up by a stranger could hold
 * whole sentences.
 */
export async function forPage<T>(
  written: string | undefined,
  ask: (path: string) => Promise<T>,
  nothing: (answer: T) => boolean,
): Promise<{ path: string; answer: T }> {
  const path = cleanPath(written);
  const plain = plainPage(path);
  if (plain === path || cleanPath(plain) !== plain) return { path, answer: await ask(path) };
  const first = await ask(plain);
  if (!nothing(first)) return { path, answer: first };
  const second = await ask(path);
  return { path, answer: nothing(second) ? first : second };
}

watchRoutes.get('/:site/watch/pages', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  const canView = Boolean(c.get('principal'));
  return c.json({
    pages: await freshAnswer(site.id, asked(c, p), () => watchPages(site, p)),
    token: canView ? viewToken(site) : null,
    base: new URL(siteBase(site)).origin,
  });
});

watchRoutes.get('/:site/watch/page', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  const path = cleanPath(q.path);
  const f = readPageFilters(q);
  return c.json(
    await freshAnswer(site.id, asked(c, p), async () => {
      const [clicks, reached, why] = await Promise.all([
        pageClicks(site, p, path, f),
        scrollReach(site, p, path, f),
        whyLeave(site, p, path, f),
      ]);
      return { path, ...clicks, reached, why };
    }),
  );
});

/**
 * "Open on your site": a lens link for this page, made for the person asking, ending in a few minutes.
 * Members and up only, never a share link, a key or a connected app: the lens shows more than totals, on the
 * owner's own screen. A GET, because it changes nothing (and so it doesn't make every report be worked out
 * again).
 */
watchRoutes.get('/:site/watch/lens', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(403, 'Open the lens from Watch in the dashboard.', 'forbidden');
  const { token, expiresAt } = lensToken(site.id, p.user.id);
  return c.json(
    { url: lensUrl(siteBase(site), cleanPath(c.req.query('path')), token, c.req.query('period') || '30d'), expiresAt },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

/** Can this page be shown inside the dashboard, and how? */
watchRoutes.get('/:site/watch/probe', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await probePage(site, cleanPath(c.req.query('path'))));
});

/** A sealed copy of the public page, for sites that forbid frames. */
watchRoutes.get('/:site/watch/copy', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  if (!limits.pageCopy.take(site.id)) throw new HttpError(429, 'Too many page loads. Wait a moment.');
  try {
    // Always the public address. Behind the front door a request arrives on the server's private one, which
    // browsers can't reach.
    const copy = await pageCopy(
      site,
      cleanPath(c.req.query('path')),
      viewToken(site),
      `${config.appOrigin}/api/event`,
      c.req.query('live') === '1',
    );
    return c.body(copy.html, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': copy.csp,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    });
  } catch (e) {
    // Their page didn't come: a 502, and said in the log.
    console.warn('[watch] copy', site.domain, (e as Error).message);
    return c.text((e as Error).message, 502);
  }
});

/** The raw rows, for the customer's own AI or scripts. */
watchRoutes.get('/:site/watch/raw', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const q = c.req.query();
  const kind = q.kind as RawKind;
  if (!RAW_KINDS.includes(kind)) throw new HttpError(400, `kind must be one of: ${RAW_KINDS.join(', ')}`);
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  return c.json({
    kind,
    rows: await rawRows(site, p, kind, {
      path: q.path ? cleanPath(q.path) : undefined,
      limit: Number(q.limit) || undefined,
      ...readPageFilters(q),
    }),
  });
});

// public, by signed link only

const VIEW_CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

/** What our drawing script reads on the customer's real page (its own tab, no dashboard around it). */
export async function viewData(c: Context, token: string): Promise<Response> {
  const siteId = readViewToken(token);
  const site = siteId ? getSite(siteId) : null;
  if (!site) return c.json({ error: 'This view link has expired.' }, 403, VIEW_CORS);
  if (!limits.viewData.take(`${site.id}:${clientIp(c) || 'x'}`)) return c.json({ error: 'Slow down.' }, 429, VIEW_CORS);
  const q = c.req.query();
  const path = cleanPath(q.path);
  const f = readPageFilters(q);
  const since = Number(q.since) || 0;
  if (since) {
    const live = await query<{ s: string; l: string; ex: number; ey: number; px: number; py: number; k: string }>(
      `SELECT selector AS s, label AS l, ex, ey, px, py, kind AS k FROM ${CLICKS} WHERE site_id = {site:String} AND path = {path:String} AND ts >= {since:DateTime64(3, 'UTC')} ORDER BY ts DESC LIMIT 40`,
      { site: site.id, path, since: chTime(since) },
    );
    return c.json({ live }, 200, VIEW_CORS);
  }
  const p = resolvePeriod(q.period, site.timezone, new Date());
  const [clicks, reached] = await Promise.all([pageClicks(site, p, path, f), scrollReach(site, p, path, f)]);
  return c.json({ ...clicks, reached }, 200, VIEW_CORS);
}

export const viewPublic = new Hono();
viewPublic.options('/api/view/:token', (c) =>
  c.body(null, 204, { ...VIEW_CORS, 'Access-Control-Allow-Methods': 'GET, OPTIONS' }),
);
viewPublic.get('/api/view/:token', (c) => viewData(c, c.req.param('token')));
// The Owner Lens on the customer's real page (watch/lens.ts): a stranger without a good token gets a 403,
// never data.
viewPublic.get('/api/lens/:token', (c) => lensAnswer(c, c.req.param('token')));

// for the customer's own AI

addTools(({ tool, access: toolAccess }) => {
  const pageArgs = {
    path: z.string().max(500).optional().describe('Page path like /pricing. Default: the home page.'),
    device: z.enum(['desktop', 'mobile', 'tablet']).optional().describe('Only this kind of screen'),
    country: z.string().length(2).optional().describe('Only this country, two letters, e.g. IN'),
  };
  tool(
    'why_people_leave',
    {
      title: 'Why people leave a page',
      description:
        'Measured reasons people left one page: each compares people who hit something (slow load, angry clicks, dead clicks, errors, hesitation, copied the price, a country, a screen, a source) with people on the same page who did not. Also returns the same page by country, screen and source. Use it to explain in human terms why people leave. These are measured links, not proof of cause.',
    },
    { ...toolArgs.siteArg, ...toolArgs.periodArgs, ...pageArgs },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const { path, answer } = await forPage(
        a.path,
        (at) => whyLeave(site, p, at, { device: a.device, country: a.country?.toUpperCase() }),
        (w) => !w.views,
      );
      return { ...toolArgs.periodInfo(p), path, ...answer };
    },
  );
  tool(
    'get_page_clicks',
    {
      title: 'Where people clicked on a page',
      description:
        'Every clicked element on one page: its visible name, CSS selector, clicks, people, angry clicks, clicks where nothing happened, and how far down the page it sits (py, 0-1000). Also how far people scroll (reached: % of views reaching each tenth of the page). No recordings and no typed text.',
    },
    { ...toolArgs.siteArg, ...toolArgs.periodArgs, ...pageArgs },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const f = { device: a.device, country: a.country?.toUpperCase() };
      const { path, answer } = await forPage(
        a.path,
        async (at) => {
          const [clicks, reached] = await Promise.all([
            pageClicks(site, p, at, f, { points: 0 }),
            scrollReach(site, p, at, f),
          ]);
          return { elements: clicks.elements, reached };
        },
        (x) => !x.elements.length && !x.reached.length,
      );
      return { ...toolArgs.periodInfo(p), path, ...answer };
    },
  );
  tool(
    'get_pages_overview',
    {
      title: 'Pages people leave from',
      description:
        'Top pages with views, people, how many ended their visit there, clicks, angry clicks, dead clicks and who is on it right now.',
    },
    { ...toolArgs.siteArg, ...toolArgs.periodArgs },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      return { ...toolArgs.periodInfo(p), pages: await watchPages(site, p) };
    },
  );
  tool(
    'get_raw_data',
    {
      title: 'Raw behavior rows',
      description:
        'Raw rows for your own analysis. kind=clicks: one row per click (element, position, country, screen, source). kind=pageviews: one row per page view (active time, scroll, angry clicks, hesitation, load time, country, language, whether it was the last page of the visit). Visits are anonymous ids. Up to 5000 rows.',
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      ...pageArgs,
      kind: z.enum(RAW_KINDS).describe('clicks or pageviews'),
      limit: z.number().int().min(1).max(5000).optional(),
    },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const rowsAt = (path?: string) =>
        rawRows(site, p, a.kind, { path, device: a.device, country: a.country?.toUpperCase(), limit: a.limit });
      const rows = a.path ? (await forPage(a.path, rowsAt, (r) => !r.length)).answer : await rowsAt();
      return { ...toolArgs.periodInfo(p), kind: a.kind, rows };
    },
  );
});
