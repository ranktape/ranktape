import { config } from '../config';
import { Hono } from 'hono';
import { db, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { resolvePeriod } from '../api/period';
import { addNote } from '../analytics/notes';
import { suggestLink, type LinkSuggestion } from './intent';
import { PLATFORMS } from './platforms';
import { qrSvg } from './qr';
import { linkDetail, linkList } from './stats';
import { createLink, deleteLink, getLink, shortUrl, updateLink, type Link, type LinkInput } from './store';
import { orElse, tell } from '../lib/fellback';

/** Pages people really visit (for "link to pricing" matching and the destination picker). Cached 10 min. */
const pageCache = new Map<string, { at: number; pages: string[] }>();
export async function knownPages(site: Site): Promise<string[]> {
  const hit = pageCache.get(site.id);
  if (hit && Date.now() - hit.at < 600_000) return hit.pages;
  const fromIndex = (
    await db.all<{ path: string }>(
      'SELECT path FROM site_urls WHERE site_id = ? ORDER BY first_seen DESC LIMIT 500',
      site.id,
    )
  ).map((r) => r.path);
  let fromEvents: string[] = [];
  try {
    fromEvents = (
      await query<{ path: string }>(
        `SELECT path FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' AND ts > now() - INTERVAL 30 DAY
         GROUP BY path ORDER BY count() DESC LIMIT 300`,
        { site: site.id },
      )
    ).map((r) => r.path);
  } catch (e) {
    // The pages we have in the app database still count.
    tell('[links] the visited pages', site.domain, e);
  }
  const pages = [...new Set([...fromEvents, ...fromIndex])];
  pageCache.set(site.id, { at: Date.now(), pages });
  return pages;
}

export function siteBase(site: Site): string {
  // Local demo sites (".local") are served from localhost while developing.
  if (site.domain.endsWith('.local')) return config.demoSiteUrl;
  if (/(^|\.)localhost(:\d+)?$/.test(site.domain)) return `http://${site.domain}`;
  return `https://${site.domain}`;
}

async function suggestion(site: Site, text: string): Promise<LinkSuggestion> {
  return suggestLink(text, {
    domain: site.domain.replace(/:\d+$/, ''),
    base: siteBase(site),
    pages: await knownPages(site),
  });
}

function userId(c: Ctx): string | null {
  const p = c.get('principal');
  return p?.kind === 'user' ? p.user.id : p?.kind === 'oauth' ? p.grant.userId : null;
}

function present(l: Link) {
  return { ...l, short_url: shortUrl(l), qr_url: `${shortUrl(l)}?qr=1` };
}

/** Create a link and drop a note on the timeline ("Shared on Reddit · r/SaaS"). */
export async function createTrackedLink(site: Site, input: LinkInput, by: string | null): Promise<Link> {
  const link = await createLink(site, input, by);
  // The note is a nice-to-have: the link is made without it.
  await addNote(site, { text: `Link created: ${link.label}`, kind: 'link', ref: link.id }, by).catch(
    orElse(null, '[links] the timeline note', site.domain),
  );
  return link;
}

export const linkRoutes = new Hono<AppEnv>();

/** As-you-type suggestion (nothing is saved). */
linkRoutes.post('/:site/links/suggest', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const body = await readJson<{ text: string }>(c);
  return c.json(await suggestion(site, body?.text || ''));
});

/** One click: describe where you'll share → get a saved, tracked link (+ short link + QR). */
linkRoutes.post('/:site/links/quick', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.api.take('links:' + site.id)) throw new HttpError(429, 'Slow down a little.');
  const body = await readJson<{ text: string; alternative?: string }>(c);
  const s = await suggestion(site, body?.text || '');
  const alt = body?.alternative ? s.alternatives.find((a) => a.content === body.alternative) : undefined;
  const link = await createTrackedLink(
    site,
    {
      url: alt?.fullUrl ?? s.fullUrl,
      platform: s.platform?.id,
      placement: s.placement,
      label: alt ? `${s.label} · ${alt.label}` : s.label,
    },
    userId(c),
  );
  return c.json(
    { link: present(link), suggestion: s, share: s.style === 'full' || s.style === 'ref' ? link.url : shortUrl(link) },
    201,
  );
});

linkRoutes.get('/:site/links/platforms', async (c) => {
  await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json(
    PLATFORMS.map((p) => ({
      id: p.id,
      name: p.name,
      group: p.group,
      style: p.style,
      sendsReferrer: p.sendsReferrer,
      tips: p.tips,
    })),
  );
});

linkRoutes.get('/:site/links/pages', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ base: siteBase(site), pages: (await knownPages(site)).slice(0, 200) });
});

linkRoutes.get('/:site/links', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const period = resolvePeriod(c.req.query('period') || '30d', site.timezone, new Date(), {
    from: c.req.query('from'),
    to: c.req.query('to'),
  });
  return c.json(
    await linkList(site, period, { archived: c.req.query('archived') === '1', held: c.req.query('compare') === '1' }),
  );
});

linkRoutes.post('/:site/links', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<LinkInput>(c);
  if (!body?.url) throw new HttpError(400, 'Add a destination URL (or use /links/quick with a description).');
  try {
    return c.json({ link: present(await createTrackedLink(site, body, userId(c))) }, 201);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

function ownLink(site: Site, id: string): Link {
  const l = getLink(id);
  if (!l || l.site_id !== site.id) throw new HttpError(404, 'Link not found');
  return l;
}

linkRoutes.get('/:site/links/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const link = ownLink(site, c.req.param('id'));
  const period = resolvePeriod(c.req.query('period') || '30d', site.timezone, new Date(), {
    from: c.req.query('from'),
    to: c.req.query('to'),
  });
  return c.json(await linkDetail(site, link, period));
});

linkRoutes.patch('/:site/links/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  ownLink(site, c.req.param('id'));
  const body = await readJson<Partial<LinkInput> & { archived?: boolean }>(c);
  try {
    return c.json({ link: present(await updateLink(c.req.param('id'), body ?? {})) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

linkRoutes.delete('/:site/links/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  ownLink(site, c.req.param('id'));
  await deleteLink(c.req.param('id'));
  return c.json({ ok: true });
});

linkRoutes.get('/:site/links/:id/qr.svg', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const link = ownLink(site, c.req.param('id'));
  const svg = qrSvg(`${shortUrl(link)}?qr=1`, {
    color: c.req.query('color'),
    background: c.req.query('bg'),
    size: Number(c.req.query('size')) || undefined,
  });
  const headers: Record<string, string> = { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=300' };
  if (c.req.query('download') === '1') headers['Content-Disposition'] = `attachment; filename="qr-${link.code}.svg"`;
  return c.body(svg, 200, headers);
});
