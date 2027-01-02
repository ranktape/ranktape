import { Hono } from 'hono';
import { z } from 'zod';
import { ROLE_RANK, createToken, roleIn } from '../auth/accounts';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { googleModes } from '../auth/routes';
import { config } from '../config';
import { getSite, type Site } from '../db/app';
import { integrationFor } from '../revenue/integrations';
import { ONE_YES, shareKey } from '../gsc/gsc';
import { orElse } from '../lib/fellback';
import { googleAuthUrl, googleEnabled, pkcePair } from '../lib/google';
import { clientIp, HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { agentPlan, pagesInGoogle } from './agent';
import {
  buildSitemap,
  cachedSitemap,
  checkAndVerify,
  checkWords,
  fileContents,
  foundStatus,
  hasScopes,
  proofOf,
  saidBing,
  startFound,
  whenSitemapLive,
} from './getfound';
import { noteAsked } from './asks';
import { mapView, turn } from './map';
import { analyticsToo } from '../connect/connect';

/** Grow → Connect's four steps, for the screen and for the owner's AI. */
export const foundRoutes = new Hono<AppEnv>();

/**
 * GET /api/google-file?site=example.com&file=google1234.html: is this the file Google gave for this website?
 * The owner's WordPress plugin asks, so it can answer Google itself. It says yes only to somebody who has the
 * name already, and the name is made to be put on the site for anybody to read.
 */
export const proofRoutes = new Hono<AppEnv>();
proofRoutes.get('/', async (c) => {
  if (!limits.proof.take(clientIp(c) || 'unknown'))
    throw new HttpError(429, 'Too many questions. Try again in a minute.', 'slow_down');
  const site = getSite((c.req.query('site') ?? '').toLowerCase().replace(/^www\./, ''));
  const file = c.req.query('file') ?? '';
  const known = site && file ? proofOf(await integrationFor(site.id, 'gsc'))?.file : null;
  if (!known || known !== file) throw new HttpError(404, 'Not a file of this website.', 'not_found');
  return c.text(fileContents(known), 200, { 'Cache-Control': 'no-store' });
});

const connectTab = (domain: string, result?: string) =>
  `${config.appUrl}/?site=${encodeURIComponent(domain)}&view=grow&tab=connect${result ? `&connect=${encodeURIComponent(result)}` : ''}`;
/** The link the owner's AI sends: it opens the Connect screen, which goes straight to Google's sign-in. */
export const signInLink = (domain: string) => `${connectTab(domain)}&found=google`;

/** Looking at the live site (a file, the home page, DNS) and maybe asking Google: a few a minute per site. */
function takeCheck(site: Site): boolean {
  return limits.found.take(`found:${site.id}`);
}

/** A sitemap built from scratch opens pages nothing has opened yet; one built in the last ten minutes is free. */
async function sitemapFor(site: Site) {
  const hit = cachedSitemap(site.id);
  if (hit) return hit;
  if (!limits.foundSitemap.take(`found-sitemap:${site.id}`))
    throw new HttpError(429, 'The sitemap was just made. Try again in a few minutes.');
  return buildSitemap(site);
}

/** Back from Google's sign-in that asked to add and prove the site. */
googleModes.set('gsc-found', async (c, tokens, data) => {
  const site = getSite(String(data.siteId ?? ''));
  const p = c.get('principal');
  if (!site?.team_id) return c.redirect(`${config.appUrl}/?connect=failed`);
  const role = p?.kind === 'user' && p.user.id === data.userId ? await roleIn(site.team_id, p.user.id) : null;
  if (!role || ROLE_RANK[role] < ROLE_RANK.admin) return c.redirect(connectTab(site.domain, 'forbidden'));
  if (!hasScopes(tokens.scope)) return c.redirect(connectTab(site.domain, 'found-permission'));
  if (!tokens.refresh_token) return c.redirect(connectTab(site.domain, 'found-retry'));
  try {
    const userId = p!.kind === 'user' ? p!.user.id : null;
    const result = await startFound(site, tokens, userId);
    const held = (await integrationFor(site.id, 'gsc'))?.config.account;
    const account = typeof held === 'string' ? held : null;
    void analyticsToo([site], tokens, { account, userId });
    void shareKey(site, account, tokens).catch(
      orElse(0, '[found] the newest key for the account’s other websites', site.domain),
    );
    return c.redirect(connectTab(site.domain, result));
  } catch (e) {
    console.error('[found] after the Google sign-in', site.domain, (e as Error).message);
    return c.redirect(connectTab(site.domain, 'found-failed'));
  }
});

foundRoutes.get('/:site/found', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return c.json(await foundStatus(site, { admin: ROLE_RANK[role] >= ROLE_RANK.admin }));
});

/** The map we keep for this site, and where each of its pages is in Google. */
foundRoutes.get('/:site/found/map', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return c.json(await mapView(site));
});

/** "Look again": a round now, for someone who just changed something. */
foundRoutes.post('/:site/found/map', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.foundSitemap.take(`found-map:${site.id}`))
    throw new HttpError(429, 'We just looked. Try again in a few minutes.');
  await turn(site);
  return c.json(await mapView(site));
});

/** The owner opened Google on one of their pages, to press Request indexing there. */
foundRoutes.post('/:site/found/asked', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const { path } = z.object({ path: z.string().min(1).max(2000) }).parse(await readJson(c));
  // Only a page of theirs that is on the list now, so nothing else is ever written down.
  if (!(await mapView(site))?.ask?.now.some((p) => p.path === path))
    throw new HttpError(404, 'That page isn’t on the list any more.', 'not_found');
  await noteAsked(site, path);
  return c.json(await mapView(site));
});

/**
 * Google's consent screen, asking to add and prove this site. Only asked for when someone presses Add to
 * Google.
 */
foundRoutes.get('/:site/found/google', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!googleEnabled()) throw new HttpError(404, 'Google is not set up on this server (GOOGLE_CLIENT_ID).');
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(403, 'Add the site to Google from the dashboard.');
  const i = await integrationFor(site.id, 'gsc');
  // Connected before Google was asked for everything at once: `again` asks for the rest.
  if (i?.has_secret && i.config.property && c.req.query('again') !== '1')
    return c.redirect(connectTab(site.domain, 'gsc'));
  const { verifier, challenge } = pkcePair();
  const state = await createToken('oauth_state', 10 * 60_000, {
    data: { mode: 'gsc-found', verifier, siteId: site.id, userId: p.user.id },
  });
  return c.redirect(googleAuthUrl({ state, challenge, scopes: ONE_YES, offline: true, loginHint: p.user.email }));
});

/** The owner (or their AI) added the proof: look for it on the live site, then let Google see it. */
foundRoutes.post('/:site/found/check', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!takeCheck(site)) throw new HttpError(429, 'Checked a moment ago. Try again in a few seconds.');
  try {
    const r = await checkAndVerify(site);
    return c.json({
      result: r.state,
      words: checkWords(r),
      ...(await foundStatus(site, { admin: ROLE_RANK[role] >= ROLE_RANK.admin })),
    });
  } catch (e) {
    console.error('[found] check', site.domain, (e as Error).message);
    throw new HttpError(502, (e as Error).message.slice(0, 200));
  }
});

/** "I deployed the sitemap": see it live, read it, and send it to Google and IndexNow. */
foundRoutes.post('/:site/found/sitemap/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!takeCheck(site)) throw new HttpError(429, 'Checked a moment ago. Try again in a few seconds.');
  const r = await whenSitemapLive(site);
  return c.json({ ...r, ...(await foundStatus(site, { admin: true })) });
});

foundRoutes.get('/:site/found/sitemap.xml', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const b = await sitemapFor(site);
  return c.body(b.xml, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Disposition': 'attachment; filename="sitemap.xml"',
    'Cache-Control': 'no-store',
  });
});

/** Google's file, ready to drop in the site's top folder. */
foundRoutes.get('/:site/found/proof-file', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const file = proofOf(await integrationFor(site.id, 'gsc'))?.file;
  if (!file) throw new HttpError(404, 'Add the site to Google first.', 'not_found');
  return c.body(fileContents(file), 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': `attachment; filename="${file}"`,
    'Cache-Control': 'no-store',
  });
});

/** The owner imported the site into Bing Webmaster Tools. */
foundRoutes.post('/:site/found/bing', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  try {
    await saidBing(site);
  } catch (e) {
    throw new HttpError(409, (e as Error).message);
  }
  return c.json(await foundStatus(site, { admin: true }));
});

addTools(({ tool, access }) => {
  tool(
    'pages_in_google',
    {
      title: 'Which pages are in Google',
      description:
        "Where every page of the site is in Google: in it, read but not kept, known but not read yet, or stopped by something, with the reason and the fix. Also the pages that were in Google and left, with the release that came in between. Use it when the owner asks why a page isn't on Google, or after a release.",
    },
    toolArgs.siteArg,
    async (a) => pagesInGoogle((await access(a.site, 'viewer')).site),
  );
  tool(
    'get_found',
    {
      web: true,
      write: true,
      title: 'Get found on Google and Bing',
      description:
        "For a site that isn't on Google or Bing yet: keeps the map of its real pages (no sitemap file needed), adds it to Google Search Console, proves it is the owner's, and puts it on Bing (IndexNow). Returns the four steps and every file to add (exact path and contents). The only step for the owner is Google's sign-in, whose link is owner_step. Once all the files are added and deployed, deployed: true checks the live site and finishes with Google and Bing.",
    },
    { ...toolArgs.siteArg, deployed: z.boolean().optional().describe('true once the files are live on the site') },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      if (a.deployed && !takeCheck(site))
        throw new ToolError('Checked a moment ago. Wait a minute, then call get_found again with deployed: true.');
      try {
        return await agentPlan(
          site,
          { deployed: a.deployed, signInLink: signInLink(site.domain), dashboard: connectTab(site.domain) },
          { sitemap: sitemapFor },
        );
      } catch (e) {
        if (e instanceof HttpError) throw new ToolError(e.message);
        throw e;
      }
    },
  );
});
