import { Hono, type Context } from 'hono';
import { freeHostOf } from '@ranktape/engine';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { db, moveSite, type Site } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { addTools, toolArgs } from '../mcp/server';
import { followMove, syncGsc } from '../gsc/gsc';
import { lookAt } from '../grow/first';
import { siteView } from '../sites/routes';
import { copiesOf, markMine, type SiteCopy } from './copies';

export const copyRoutes = new Hono<AppEnv>();

function needsAccount(c: Context<AppEnv>) {
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
}

interface CopiesView {
  copies: SiteCopy[];
  mine: SiteCopy[];
  /** the site's own address leads here: its visits count. `main`: it could be the site's address from now on */
  moved: Array<SiteCopy & { main: boolean }>;
  /** a domain running the tag of a site still at a free address: only its owner knows */
  maybe: SiteCopy[];
  /** the app's free address, next to its own domain */
  spare: SiteCopy[];
  unproven: number;
}

/**
 * The site's other addresses by what they are, and how many we couldn't prove (seen from a few people at
 * least).
 */
async function copiesView(site: Pick<Site, 'id' | 'domain'>): Promise<CopiesView> {
  const all = (await copiesOf(site.id)).filter((c) => c.host !== site.domain);
  return {
    copies: all.filter((c) => c.status === 'copy' || c.status === 'theirs'),
    mine: all.filter((c) => c.status === 'mine'),
    // A domain that only forwards to the free address is where people land, yet nobody should call the site
    // by it.
    moved: all.filter((c) => c.status === 'moved').map((c) => ({ ...c, main: !freeHostOf(c.host) })),
    maybe: all.filter((c) => c.status === 'maybe'),
    spare: all.filter((c) => c.status === 'spare'),
    unproven: all.filter((c) => c.status === 'unverified' && c.people >= 3).length,
  };
}

copyRoutes.get('/:site/copies', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await copiesView(site));
});

/** "That's mine": the owner's word on an address. A new domain of theirs is counted from then on (markMine). */
copyRoutes.post('/:site/copies/mine', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ host?: unknown; mine?: unknown }>(c, 2_000);
  if (!body || typeof body.host !== 'string' || body.host.length > 253 || typeof body.mine !== 'boolean')
    throw new HttpError(400, 'Send the host and mine: true or false.');
  if (!(await markMine(site.id, body.host, body.mine))) throw new HttpError(404, 'No such address.');
  return c.json(await copiesView(site));
});

/**
 * The site is at this address from now on: every report, check and search uses it, and the old one stays
 * counted.
 */
copyRoutes.post('/:site/move', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = await readJson<{ host?: unknown }>(c, 2_000);
  const host = typeof body?.host === 'string' ? body.host : '';
  // Only an address where this site's tag was found, and that is the owner's by proof or by their own word.
  const known = (await copiesOf(site.id)).find((x) => x.host === host && (x.status === 'moved' || x.status === 'mine'));
  if (!known || freeHostOf(host)) throw new HttpError(404, 'No such address.');
  try {
    const moved = await moveSite(site.id, host);
    await db.run('DELETE FROM site_copies WHERE site_id = ? AND host = ?', site.id, host);
    // Whoever pressed it is looking: read the site at its new address in front of everything nobody is
    // waiting for.
    lookAt(moved, { now: true });
    void followMove(moved)
      .then((p) => (p ? syncGsc(moved, { days: 90 }) : null))
      .catch((e) => console.error('[copies] Search Console after a move', moved.domain, (e as Error).message));
    return c.json({ site: siteView(moved, role) });
  } catch (e) {
    throw new HttpError(409, (e as Error).message);
  }
});

addTools(({ tool, access }) => {
  tool(
    'get_site_copies',
    {
      title: 'Other addresses of your site',
      description:
        "Other addresses showing the site's own pages with its RankTape script on them, each proved by opening it. new_home: the site's own address leads there, so its visits count. ask_owner: a domain running the script of a site still at a free address; only the owner knows if it is theirs. spare: the app's free address beside its own domain, with what it tells Google (points = names the main address, hidden = not to be listed, open = Google may list it instead) and how many people came to it from a search or an AI answer. copies: clones, scams and mirrors, never counted. pages_opened is how many pages were opened there.",
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      const v = await copiesView(site);
      const row = (x: SiteCopy) => ({
        host: x.host,
        page: x.page,
        pages_opened: x.hits,
        first_seen: new Date(x.first_seen).toISOString(),
        last_seen: new Date(x.last_seen).toISOString(),
      });
      return {
        new_home: v.moved.map(row),
        ask_owner: v.maybe.map(row),
        spare: v.spare.map((x) => ({ ...row(x), tells_google: x.tells, came_from_search_or_ai: x.found })),
        copies: v.copies.map(row),
        owners_own: v.mine.map(row),
        unproven: v.unproven,
      };
    },
  );
});
