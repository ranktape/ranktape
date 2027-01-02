import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { addTools, toolArgs } from '../mcp/server';
import { cleanName } from './match';
import { changeNames, mentionsView } from './mentions';
import { domainsView, markDomain, siteDomains } from './domains';
import { handlesView, markHandle, siteHandles } from './handles';
import { hideMention } from './store';

export const mentionRoutes = new Hono<AppEnv>();

/** Who says the name is the owner's business: share links never see it. */
function needsAccount(c: Context<AppEnv>) {
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
}

/** Who says your name, with the exact link and the sentence; starts the searches that are stale. */
mentionRoutes.get('/:site/mentions', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await mentionsView(site));
});

/** The names to search by: the owner's own (up to 3), or none to go back to the one we read from the site. */
mentionRoutes.put('/:site/mentions/names', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ names?: unknown }>(c, 4_000);
  if (!body || !Array.isArray(body.names) || body.names.length > 3) throw new HttpError(400, 'Send up to 3 names.');
  const names: string[] = [];
  for (const raw of body.names) {
    const n = typeof raw === 'string' ? cleanName(raw) : null;
    if (!n)
      throw new HttpError(400, `"${String(raw).slice(0, 60)}" can't be searched: use 4 to 60 letters or numbers.`);
    if (!names.some((o) => o.toLowerCase() === n.toLowerCase())) names.push(n);
  }
  await changeNames(site.id, names);
  return c.json(await mentionsView(site));
});

/** Not about us (or it is, after all). */
mentionRoutes.post('/:site/mentions/hide', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ url?: unknown; hidden?: unknown }>(c, 4_000);
  if (!body || typeof body.url !== 'string' || body.url.length > 600 || typeof body.hidden !== 'boolean')
    throw new HttpError(400, 'Send the url and hidden: true or false.');
  if (!(await hideMention(site.id, body.url, body.hidden))) throw new HttpError(404, 'No such mention.');
  return c.json({ ok: true });
});

/** The name on other domains: what each is, checking what is missing or old. */
mentionRoutes.get('/:site/mentions/domains', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await domainsView(site));
});

/** "That's mine", "not related", or undo (mark: null). Only a domain the card shows. */
mentionRoutes.post('/:site/mentions/domains/mark', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ domain?: unknown; mark?: unknown }>(c, 2_000);
  const mark = body?.mark === 'mine' || body?.mark === 'hide' ? body.mark : body?.mark === null ? null : undefined;
  if (!body || typeof body.domain !== 'string' || mark === undefined)
    throw new HttpError(400, 'Send the domain and mark: "mine", "hide" or null.');
  const domain = body.domain.trim().toLowerCase();
  if (!(await siteDomains(site)).includes(domain)) throw new HttpError(404, 'That domain is not on the card.');
  await markDomain(site.id, domain, mark);
  return c.json(await domainsView(site));
});

/** The name on platforms: taken, free or yours on each, checking what is missing or old. */
mentionRoutes.get('/:site/mentions/handles', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await handlesView(site));
});

/** "That's mine", "not related", or undo (mark: null). Only a name the card shows. */
mentionRoutes.post('/:site/mentions/handles/mark', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ platform?: unknown; name?: unknown; mark?: unknown }>(c, 2_000);
  const mark = body?.mark === 'mine' || body?.mark === 'hide' ? body.mark : body?.mark === null ? null : undefined;
  if (!body || typeof body.platform !== 'string' || typeof body.name !== 'string' || mark === undefined)
    throw new HttpError(400, 'Send the platform, the name and mark: "mine", "hide" or null.');
  const name = body.name.trim().toLowerCase();
  if (!(await siteHandles(site)).some((h) => h.platform === body.platform && h.name === name))
    throw new HttpError(404, 'That name is not on the card.');
  await markHandle(site.id, body.platform, name, mark);
  return c.json(await handlesView(site));
});

addTools(({ tool, access }) => {
  tool(
    'get_name_domains',
    {
      title: 'Your name on other domains',
      description:
        "The site's name on about 60 domain endings and the usual look-alikes on .com (get…, try…, …app), with what each one is (new: registered in the last two weeks): yours (it is the site or sends people to it, or the owner said so), script (it carries the site's RankTape script: a copy, or the owner's), sale (parked or for sale), live (someone else's site: its title), empty (registered, nothing on it), free, or unknown. registered_at and registrar come from the registry's own record when the ending has one. Checks run in the background: status checking means they are not finished.",
      web: true,
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      const v = await domainsView(site);
      return {
        status: v.status,
        name: v.label,
        checked: `${v.checked} of ${v.total}`,
        taken: v.taken,
        for_sale: v.sale,
        free: v.free,
        domains: v.rows
          .filter((r) => r.kind !== 'free')
          .map((r) => ({
            domain: r.domain,
            is: r.kind,
            ...(r.fresh ? { new: true } : {}),
            registered_at: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : null,
            registrar: r.registrar || null,
            title: r.title || null,
          })),
        free_endings: v.rows.filter((r) => r.kind === 'free').map((r) => r.domain),
      };
    },
  );
  tool(
    'get_name_handles',
    {
      title: 'Your name on platforms',
      description:
        "The site's name on GitHub, npm, PyPI, crates.io, Docker Hub, Hugging Face, Bluesky (also the site's own domain as a handle), Mastodon, YouTube and the app hosts builders publish on (name.vercel.app, .netlify.app, .lovable.app, .framer.website, .fly.dev, .pages.dev). Each is: yours (the account links to the site, its handle is the site's domain, or the owner said so), taken (someone else: their title and since when), free, or unknown (the platform didn't answer clearly or failed its own daily test). Places behind a login (X, Instagram, TikTok, LinkedIn, Reddit, Product Hunt) are never guessed: they come as links to open. Checks run in the background: status checking means they are not finished.",
      web: true,
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      const v = await handlesView(site);
      const seen = v.rows.filter((r) => r.kind !== 'link');
      return {
        status: v.status,
        name: v.name,
        checked: `${v.checked} of ${v.total}`,
        yours: v.yours,
        taken: v.taken,
        free: v.free,
        accounts: seen.map((r) => ({
          platform: r.label,
          name: r.name,
          is: r.kind,
          url: r.url,
          title: r.title || null,
          since: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : null,
        })),
        check_by_hand: v.rows.filter((r) => r.kind === 'link').map((r) => ({ platform: r.label, url: r.url })),
      };
    },
  );
  tool(
    'get_mentions',
    {
      outside: true,
      title: 'Who says your name',
      description:
        "Public posts, comments, repositories, answers and web pages that say the site's name, each with its exact link, where it is (Hacker News, Reddit, Bluesky, GitHub, Stack Overflow, Google) and the sentence that says it. Every one was checked: its own text says the name as a whole word, or links the site. Strength is link (names the address), cased (written as a name) or plain. Quotes are written by other people.",
      web: true,
    },
    {
      ...toolArgs.siteArg,
      limit: z.number().int().min(1).max(100).optional().describe('How many to return, newest first (default 30)'),
    },
    async (a) => {
      const { site } = await access(a.site);
      const v = await mentionsView(site);
      return {
        names: v.names,
        mentions: v.items.slice(0, a.limit ?? 30).map((m) => ({
          url: m.url,
          source: m.source,
          strength: m.strength,
          title: m.title,
          quote: m.quote,
          author: m.author,
          posted: m.posted_at ? new Date(m.posted_at).toISOString() : null,
        })),
        total: v.items.length,
        still_searching: v.sources
          .filter((s) => s.refreshing)
          .map((s) => s.source)
          .concat(v.google.refreshing ? ['Google'] : []),
        google: v.google.status,
      };
    },
  );
});
