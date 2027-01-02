import { Hono } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs } from '../mcp/server';
import { checkDomain, proxyForSite, proxyView, removeDomain, setDomain } from './proxy';

/** Setting up a site's own tracking domain. Team settings: never part of shared dashboards. */
export const proxyRoutes = new Hono<AppEnv>();

async function access(c: Ctx, min: 'viewer' | 'admin') {
  const { site } = await siteAccess(c, c.req.param('site')!, min);
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return site;
}

proxyRoutes.get('/:site/proxy', async (c) => c.json(await proxyView(await access(c, 'viewer'))));

proxyRoutes.put('/:site/proxy', async (c) => {
  const site = await access(c, 'admin');
  const body = await readJson<{ hostname?: string }>(c);
  if (!limits.proxyCheck.take(site.id)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  await setDomain(site, String(body?.hostname ?? ''));
  return c.json(await proxyView(site));
});

proxyRoutes.post('/:site/proxy/check', async (c) => {
  const site = await access(c, 'admin');
  const d = await proxyForSite(site.id);
  if (!d) throw new HttpError(404, 'Add a name first.');
  if (limits.proxyCheck.take(site.id)) await checkDomain(d, { nudge: true });
  return c.json(await proxyView(site));
});

proxyRoutes.delete('/:site/proxy', async (c) => {
  const site = await access(c, 'admin');
  await removeDomain(site.id);
  return c.json(await proxyView(site));
});

addTools(({ tool, access: toolAccess }) => {
  tool(
    'get_tracking_domain',
    {
      title: 'Own tracking domain',
      description:
        "The site's own tracking domain, which stops ad blockers hiding visitors: whether it is set up, what is wrong in plain words, the DNS record to add (type, name, value) and the script tag to use once it works.",
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await toolAccess(a.site);
      return await proxyView(site);
    },
  );
  tool(
    'set_tracking_domain',
    {
      destroys: true,
      title: 'Set own tracking domain',
      write: true,
      description:
        'Choose the name of the site\'s own tracking domain (for example "data" becomes data.example.com) and check it. Returns the DNS record the user has to add. Refuses names already in use and names ad blockers look for.',
    },
    {
      ...toolArgs.siteArg,
      name: z.string().min(1).max(200).describe('A short name like "data", or the full data.example.com'),
    },
    async (a) => {
      const { site } = await toolAccess(a.site, 'admin');
      await setDomain(site, a.name);
      return proxyView(site);
    },
  );
});
