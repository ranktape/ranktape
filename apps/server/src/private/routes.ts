import { Hono } from 'hono';
import { z } from 'zod';
import { personOnly, siteAccess, type AppEnv } from '../auth/middleware';
import { ensurePrivateAlert } from '../alerts/alerts';
import { config } from '../config';
import { updateSite, type Site } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import {
  MOST_AREAS,
  checkPrivate,
  cleanPrivatePath,
  describePerson,
  dropPrivate,
  privateArea,
  privateChecks,
  privateIdeas,
  privatePeople,
  type PrivateCheck,
} from './private';

/**
 * Private pages. Naming an address, and taking one off the list, is for a signed-in person only: the list
 * decides which visits are left out of the website's numbers, and which doors are watched. A key or a
 * connected AI can read the list and try any address from outside.
 */
export const privateRoutes = new Hono<AppEnv>();

const DAY = 86_400_000;

/** What the owner sees, and what an AI is told: never the marks people are told apart by. */
async function privateView(site: Site, now = Date.now()) {
  const [people, checks, ideas] = await Promise.all([
    privatePeople(site.id, now),
    privateChecks(site.id),
    privateIdeas(site),
  ]);
  const areas = (site.settings.privatePaths ?? []).map((path) => {
    const here = people.filter((p) => p.area === path);
    const month = here.filter((p) => p.last_at > now - 30 * DAY);
    return {
      path,
      /** different people in the last 30 days */
      people: month.length,
      /** of those, how many got a page that opened */
      opened: month.filter((p) => p.opened > 0).length,
      lastAt: here[0]?.last_at ?? null,
      check: (checks[path] ?? null) as PrivateCheck | null,
    };
  });
  return {
    areas,
    people: people.slice(0, 100).map((p, i) => ({
      id: `${i}-${p.first_at}`,
      area: p.area,
      who: describePerson(p),
      country: p.country,
      firstAt: p.first_at,
      lastAt: p.last_at,
      visits: p.visits,
      opened: p.opened,
      page: p.last_path,
      /** nobody from this place on this kind of device had been here before */
      isNew: p.fresh === 1 && p.first_at > now - 7 * DAY,
    })),
    ideas,
    most: MOST_AREAS,
  };
}

const pathFrom = (body: { path?: unknown } | null | undefined): string => {
  const path = cleanPrivatePath(body?.path);
  if (!path)
    throw new HttpError(400, "Type the address of the private area, like /admin. The whole website can't be one.");
  return path;
};

privateRoutes.get('/:site/private', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  return c.json(await privateView(site));
});

privateRoutes.post('/:site/private', async (c) => {
  const user = personOnly(c, 'say which pages are private');
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const path = pathFrom(await readJson<{ path?: unknown }>(c, 2000));
  const list = site.settings.privatePaths ?? [];
  if (privateArea(site, path)) throw new HttpError(400, 'That address is already inside a private area.');
  if (list.length >= MOST_AREAS) throw new HttpError(400, `Up to ${MOST_AREAS} private areas per website.`);
  // An area that holds an older, narrower one takes its place.
  const lower = path.toLowerCase();
  const kept = list.filter((a) => !(a.toLowerCase() === lower || a.toLowerCase().startsWith(lower + '/')));
  const next = await updateSite(site.id, { settings: { ...site.settings, privatePaths: [...kept, path] } });
  await ensurePrivateAlert(next, user.email, user.id);
  // What a stranger gets is looked at straight away, so the first thing the owner sees is an answer.
  if (limits.heavy.take('private:' + site.id))
    await checkPrivate(next, path).catch((e) => console.error('[private] check', site.domain, (e as Error).message));
  return c.json(await privateView(next));
});

privateRoutes.delete('/:site/private', async (c) => {
  personOnly(c, 'stop watching a private area');
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const path = pathFrom(await readJson<{ path?: unknown }>(c, 2000));
  const list = site.settings.privatePaths ?? [];
  if (!list.includes(path)) throw new HttpError(404, 'That address is not on the list.');
  const next = await updateSite(site.id, {
    settings: { ...site.settings, privatePaths: list.filter((a) => a !== path) },
  });
  await dropPrivate(site.id, path);
  return c.json(await privateView(next));
});

/** Try an address from outside, as a stranger. Any address on the website, watched or not. */
privateRoutes.post('/:site/private/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const path = pathFrom(await readJson<{ path?: unknown }>(c, 2000));
  if (!limits.heavy.take('private:' + site.id)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  return c.json({ check: await checkPrivate(site, path), watched: privateArea(site, path) !== null });
});

// AI tools

const ownerLink = (site: Site, path?: string): string =>
  `${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=settings&tab=private${path ? `&add=${encodeURIComponent(path)}` : ''}`;

addTools(({ tool, access }) => {
  tool(
    'private_pages',
    {
      title: 'Private pages',
      description:
        'Pages only the owner should open (an admin panel, a back office): which addresses are watched, who opened them in the last 90 days (place and device, never an address), and what a stranger got the last time each was tried from outside. Visits to these pages are left out of every other number. Only the owner can add or remove an address, in RankTape.',
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      return { ...(await privateView(site)), owner_adds_them_here: ownerLink(site) };
    },
  );

  tool(
    'check_private_page',
    {
      web: true,
      title: 'Try a private page from outside',
      description:
        'Open one address of the site the way a stranger would (no sign-in) and say what came back: hidden (404), locked (401/403), a sign-in, or open. Also says whether robots.txt or the sitemap give the address away, whether it asks search engines to leave it out, and whether Google or a crawler has already been there. Each finding with something to change has a `fix`. Use it after changing how the site protects an admin area, to prove the change.',
    },
    { ...toolArgs.siteArg, path: z.string().min(1).max(300).describe('The address on this site, like /admin') },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const path = cleanPrivatePath(a.path);
      if (!path)
        throw new ToolError(
          "Give the address of the area on this site, like /admin. The front page alone can't be checked this way.",
        );
      if (!limits.heavy.take('private:' + site.id)) throw new ToolError('One moment. Try again in a few seconds.');
      const check = await checkPrivate(site, path);
      const watched = privateArea(site, path) !== null;
      return {
        check,
        watched,
        next: watched
          ? check.findings.some((f) => f.state === 'bad')
            ? 'Make each `fix`, deploy, then call this again to prove it.'
            : 'Nothing gives this address away. The owner is told when someone new opens it.'
          : `This address is not watched yet, so visits to it still count as traffic and nobody is told who opens it. Only the owner can add it. Give them this link, which opens RankTape with the address filled in: ${ownerLink(site, path)}`,
      };
    },
  );
});
