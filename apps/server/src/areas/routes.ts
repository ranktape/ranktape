import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../auth/middleware';
import { siteAccess } from '../auth/middleware';
import { kvGet, kvSet, updateSite, type Site } from '../db/app';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { HttpError, readJson } from '../lib/http';
import { cleanWatch } from './areas';
import { findAreas, type Found } from './find';

export const areaRoutes = new Hono<AppEnv>();

const foundKey = (siteId: string) => `areas:found:${siteId}`;
const AGAIN_MS = 60_000;
const MOST_AT_ONCE = 3;
let looking = 0;
const inFlight = new Map<string, Promise<Found>>();

/** How the screen reads the choice: never set means everything is counted, as before this screen existed. */
const choiceOf = (w: { areas: unknown[]; roles: unknown[]; at: number } | undefined) => w ?? null;

areaRoutes.get('/:site/areas', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({
    choice: choiceOf(site.settings.watch),
    found: await kvGet<Found>(foundKey(site.id)),
    recordings: Boolean(site.settings.rec?.on),
  });
});

const BUSY = 'We are looking at other websites right now. Try again in a minute.';

/**
 * Look at the website: the last look if it is under a minute old (10 seconds when asked again), one look at a
 * time per site, and three sites at once.
 */
async function lookAt(site: Site, again: boolean): Promise<Found | 'busy'> {
  const last = await kvGet<Found>(foundKey(site.id));
  if (last && Date.now() - last.at < AGAIN_MS && !again) return last;
  if (last && Date.now() - last.at < AGAIN_MS / 6) return last;
  let job = inFlight.get(site.id);
  if (!job) {
    if (looking >= MOST_AT_ONCE) return 'busy';
    looking++;
    job = findAreas(site)
      .then(async (found) => {
        await kvSet(foundKey(site.id), found);
        return found;
      })
      .finally(() => {
        looking--;
        inFlight.delete(site.id);
      });
    inFlight.set(site.id, job);
  }
  return job;
}

areaRoutes.post('/:site/areas/look', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const found = await lookAt(site, c.req.query('again') === '1');
  if (found === 'busy') throw new HttpError(429, BUSY);
  return c.json({ found });
});

areaRoutes.put('/:site/areas', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  let watch;
  try {
    watch = cleanWatch(await readJson(c), site);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const next = await updateSite(site.id, { settings: { ...site.settings, watch } });
  return c.json({ choice: next.settings.watch });
});

// for the owner's AI

const OFF_MEANS =
  "Off: page views, time and clicks there aren't kept, and nothing there is recorded. Sign-ups and sales made there still count.";

addTools(({ tool, access }) => {
  tool(
    'get_watch_areas',
    {
      title: 'What we watch',
      web: true,
      description:
        "The parts of the website beyond its public pages (sign-in, the app, admin, sellers…) with where each was found, the roles the app names, and the owner's choice of what counts. choice null means it was never set: everything is counted. Looks at the website when nobody has, or with look_again.",
    },
    { ...toolArgs.siteArg, look_again: z.boolean().optional().describe('Look at the website again now') },
    async (a) => {
      const { site } = await access(a.site);
      let found = await kvGet<Found>(foundKey(site.id));
      if (a.look_again || !found) {
        // Looking opens the website's pages, so it is for people who may change the settings, as on the
        // screen.
        const { site: own } = await access(a.site, 'admin').catch(() => {
          throw new ToolError(
            found
              ? 'Looking again needs someone who may change the settings. Here is the last look: call without look_again.'
              : 'Nobody has looked at this website yet, and looking needs someone who may change the settings.',
          );
        });
        const looked = await lookAt(own, Boolean(a.look_again));
        if (looked === 'busy') throw new ToolError(BUSY);
        found = looked;
      }
      return {
        choice: choiceOf(site.settings.watch),
        found,
        recordings: Boolean(site.settings.rec?.on),
        off_means: OFF_MEANS,
      };
    },
  );
  tool(
    'set_watch_areas',
    {
      title: 'Choose what we watch',
      write: true,
      destroys: true,
      description: `Replace the owner's choice of which parts of the website count. Takes every part to switch, like {"where": "/dashboard", "role": "Signed-in users", "count": false}. A part left out is counted like a public page. Public pages always count. ${OFF_MEANS} Turning a part off loses its numbers from then on.`,
    },
    {
      ...toolArgs.siteArg,
      areas: z
        .array(
          z.object({
            where: z.string().min(1).max(200).describe('A path like /dashboard, a host like app.example.com, or both'),
            role: z.string().min(1).max(40).describe('Who uses it, like "Admins"'),
            count: z.boolean().describe('true to count it'),
            rec: z.boolean().optional().describe('Record screens there, when recordings are on and it counts'),
          }),
        )
        .max(30)
        .describe('Every part to switch, found on the site or named by the owner'),
      roles: z
        .array(z.object({ name: z.string().min(1).max(40), count: z.boolean() }))
        .max(30)
        .optional()
        .describe("Roles the app names, and whether each one's visits count"),
    },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      let watch;
      try {
        watch = cleanWatch(
          {
            areas: a.areas.map((x) => ({ ...x, rec: x.rec ?? x.count })),
            roles: a.roles ?? site.settings.watch?.roles ?? [],
          },
          site,
        );
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
      const next = await updateSite(site.id, { settings: { ...site.settings, watch } });
      return { choice: next.settings.watch, off_means: OFF_MEANS };
    },
  );
});
