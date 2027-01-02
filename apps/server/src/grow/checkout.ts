import { Hono } from 'hono';
import { checkCheckout, hostOf, type CheckoutRoad, type Fetcher } from '@ranktape/engine';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { db, getSite, type Site } from '../db/app';
import { HttpError } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { engineFetcher } from './fetcher';
import { getProfile, onProfileSaved, profileRivals, type ProductProfile } from './profile';
import { latestTest } from './store';
import type { SavedGaps } from './gaps';
import { library, namedByAi } from './traffic';
import { orElse, tell } from '../lib/fellback';

/**
 * Can a shopping AI buy from this site? Walked for real, kept, and walked again every week, so a change shows
 * up by itself.
 */
export interface CheckoutCheck extends CheckoutRoad {
  at: number;
  /** how many steps passed each time, oldest first */
  history: Array<{ at: number; passed: number }>;
}

/** What a rival's public pages show, walked up to the price. Never their cart. */
interface RivalLooks {
  at: number;
  /** priceSeen: the price the test read on their pages, for when their road found none */
  rows: Array<{ name: string; url: string; priceSeen?: string; road: CheckoutRoad | null }>;
}

const WEEK = 7 * 86_400_000;
const running = new Set<string>();
const looking = new Set<string>();
const MOST_RIVALS = 6;
/** A site mapped into areas has rivals in each: enough to look at the main ones of every area. */
const MOST_RIVALS_MAPPED = 12;

export async function checkoutStatus(siteId: string): Promise<CheckoutCheck | null> {
  const row = await db.get<{ value: string }>(
    "SELECT value FROM grow_library WHERE site_id = ? AND doc = 'checkout'",
    siteId,
  );
  if (!row) return null;
  try {
    return JSON.parse(row.value) as CheckoutCheck;
  } catch (e) {
    tell('[grow] reading the saved checkout check', siteId, e);
    return null;
  }
}

export async function runCheckout(
  site: Site,
  fetcher: Fetcher = engineFetcher,
  now = Date.now(),
): Promise<CheckoutCheck> {
  const road = await checkCheckout(new URL(siteBase(site)).origin, fetcher);
  const before = await checkoutStatus(site.id);
  const check: CheckoutCheck = {
    ...road,
    at: now,
    history: [
      ...(before?.history ?? []),
      { at: now, passed: road.steps.filter((s) => s.state === 'pass').length },
    ].slice(-30),
  };
  // The first page never answered: the site is down, its checkout isn't lost. What we knew stays, with no dip
  // in its line.
  const down = (c: { steps: CheckoutCheck['steps'] }) =>
    c.steps.some((s) => s.id === 'door' && s.reason === 'unreachable');
  if (before && down(road) && !down(before)) return check;
  await db.run(
    "INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, 'checkout', ?, ?) ON CONFLICT(site_id, doc) DO UPDATE SET value = excluded.value, at = excluded.at",
    site.id,
    JSON.stringify(check),
    now,
  );
  return check;
}

export async function rivalLooks(siteId: string): Promise<RivalLooks | null> {
  const row = await db.get<{ value: string }>(
    "SELECT value FROM grow_library WHERE site_id = ? AND doc = 'rival_looks'",
    siteId,
  );
  if (!row) return null;
  try {
    return JSON.parse(row.value) as RivalLooks;
  } catch (e) {
    tell("[grow] reading the saved look at rivals' checkouts", siteId, e);
    return null;
  }
}

/** The rivals somebody named on the Rivals page, by their websites (racing.ts keeps them). */
const namedRivals = async (siteId: string): Promise<Array<{ name: string; url: string }>> =>
  ((await library.read<SavedGaps | null>(siteId, 'gaps', null))?.given ?? []).map((g) => ({
    name: g.name,
    url: `https://${g.host}/`,
  }));

/**
 * The rivals to look at, one at a time, so it stays a light touch on their sites: the ones the owner named,
 * then those the owner's AI mapped, area by area (each area's main rival first), else the ones the latest
 * test reached.
 */
export async function lookAtRivals(
  site: Site,
  fetcher: Fetcher = engineFetcher,
  now = Date.now(),
): Promise<RivalLooks> {
  const [latest, profile] = await Promise.all([
    latestTest(site.id),
    getProfile(site.id).catch(orElse(null, '[rivals] the product map', site.domain)),
  ]);
  const tested = new Map((latest?.report?.rivals?.rivals ?? []).map((r) => [r.name.toLowerCase(), r]));
  const given = await namedRivals(site.id);
  const hostsGiven = new Set(given.map((g) => hostOf(g.url).replace(/^www\./, '')));
  const found = (
    profile
      ? profileRivals(profile).map((r) => ({
          name: r.name,
          url: r.url,
          priceSeen: tested.get(r.name.toLowerCase())?.priceSeen ?? '',
        }))
      : [...tested.values()]
  )
    .filter((r) => r.url && !hostsGiven.has(hostOf(r.url).replace(/^www\./, '')))
    .slice(0, (profile ? MOST_RIVALS_MAPPED : MOST_RIVALS) - given.length);
  const rivals = [
    ...given.map((g) => ({ ...g, priceSeen: tested.get(g.name.toLowerCase())?.priceSeen ?? '' })),
    ...found,
  ];
  const rows: RivalLooks['rows'] = [];
  for (const r of rivals) {
    let road: CheckoutRoad | null = null;
    try {
      road = await checkCheckout(new URL(r.url).origin, fetcher, { rival: true });
    } catch (e) {
      console.error('[rivals]', r.name, (e as Error).message);
    }
    rows.push({ name: r.name, url: r.url, ...(r.priceSeen ? { priceSeen: r.priceSeen } : {}), road });
  }
  const looks: RivalLooks = { at: now, rows };
  await db.run(
    "INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, 'rival_looks', ?, ?) ON CONFLICT(site_id, doc) DO UPDATE SET value = excluded.value, at = excluded.at",
    site.id,
    JSON.stringify(looks),
    now,
  );
  return looks;
}

export const rivalsWeb: { fetcher: Fetcher } = { fetcher: engineFetcher };
/** Whether the rivals of this site are being looked at right now. */
export const lookingAtRivals = (siteId: string): boolean => looking.has(siteId);

export function startLooking(site: Site): void {
  if (looking.has(site.id)) return;
  looking.add(site.id);
  void lookAtRivals(site, rivalsWeb.fetcher)
    .catch((e) => console.error('[rivals]', site.domain, (e as Error).message))
    .finally(() => {
      looking.delete(site.id);
      publish(site.id, 'grow', { type: 'rivals' });
    });
}

// A new map of the product names new rivals: look at them at once, so the screen fills in by itself.
onProfileSaved((site) => {
  if (limits.growSitemap.take(`rivals:${site.id}`)) startLooking(site);
});

/**
 * Runs out of sight, and tells the screen when it's done. It reads several pages, so it can take a little
 * while.
 */
function startCheckout(site: Site): void {
  if (running.has(site.id)) return;
  running.add(site.id);
  void runCheckout(site)
    .catch((e) => console.error('[checkout]', site.domain, (e as Error).message))
    .finally(() => {
      running.delete(site.id);
      publish(site.id, 'grow', { type: 'checkout' });
    });
}

export const checkoutRoutes = new Hono<AppEnv>();

checkoutRoutes.get('/:site/grow/checkout', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return c.json({ check: await checkoutStatus(site.id), running: running.has(site.id) });
});

checkoutRoutes.post('/:site/grow/checkout', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!running.has(site.id) && !limits.growSitemap.take(`checkout:${site.id}`))
    throw new HttpError(429, 'You ran this many times just now. Try again in a few minutes.');
  startCheckout(site);
  return c.json({ check: await checkoutStatus(site.id), running: true }, 202);
});

checkoutRoutes.get('/:site/grow/rivals', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const [looks, you, named, profile, given] = await Promise.all([
    rivalLooks(site.id),
    checkoutStatus(site.id),
    namedByAi(site),
    getProfile(site.id).catch(orElse<ProductProfile | null>(null, '[rivals] the product map', site.domain)),
    namedRivals(site.id),
  ]);
  return c.json({ looks, you, named, given, profile, running: looking.has(site.id) });
});

checkoutRoutes.post('/:site/grow/rivals', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!looking.has(site.id) && !limits.growSitemap.take(`rivals:${site.id}`))
    throw new HttpError(429, 'You ran this many times just now. Try again in a few minutes.');
  startLooking(site);
  // The comparison needs your own road too.
  if (!(await checkoutStatus(site.id))) startCheckout(site);
  return c.json({ running: true }, 202);
});

/** Once a week, for every site that has been walked at least once. */
export async function recheckDue(now = Date.now(), fetcher: Fetcher = engineFetcher): Promise<number> {
  const rows = await db.all<{ site_id: string; doc: string; at: number }>(
    "SELECT site_id, doc, at FROM grow_library WHERE doc IN ('checkout', 'rival_looks')",
  );
  let n = 0;
  for (const r of rows) {
    if (now - Number(r.at) < WEEK) continue;
    const site = getSite(r.site_id);
    if (!site) continue;
    if (r.doc === 'checkout')
      await runCheckout(site, fetcher, now).catch((e) =>
        console.error('[checkout] weekly', site.domain, (e as Error).message),
      );
    else
      await lookAtRivals(site, fetcher, now).catch((e) =>
        console.error('[rivals] weekly', site.domain, (e as Error).message),
      );
    publish(site.id, 'grow', { type: r.doc === 'checkout' ? 'checkout' : 'rivals' });
    n++;
  }
  return n;
}

export function startCheckoutLoop(): () => void {
  let walking = false;
  const t = setInterval(() => {
    if (walking) return;
    walking = true;
    void recheckDue()
      .catch((e) => console.error('[checkout] loop', (e as Error).message))
      .finally(() => {
        walking = false;
      });
  }, 3_600_000);
  return () => clearInterval(t);
}

addTools(({ tool, access }) => {
  tool(
    'look_at_rivals',
    {
      web: true,
      title: 'How this site compares with its rivals for shopping AIs',
      description:
        "Reads each rival's public pages up to the price, as a plain visitor, and compares them with this site: whether AI is let in, what they charge, whether machines can read their product data, and how often AI answers named them. It never touches a rival's cart. Rivals come from the product map, the main rival of each area first, else from the latest test. Takes up to a few minutes.",
      write: true,
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.growSitemap.take(`rivals:${s.id}`))
        throw new ToolError('This ran many times just now. Try again in a few minutes.');
      const [looks, you, named] = await Promise.all([lookAtRivals(s), checkoutStatus(s.id), namedByAi(s)]);
      return { looks, you, named };
    },
  );
  tool(
    'check_checkout',
    {
      web: true,
      title: 'Can an AI buy from this site?',
      description:
        "Walks the road a shopping AI takes: gets in (door), finds something to buy (offer), reads its price (price), puts it in a cart as a guest (cart), reaches the checkout (checkout). It stops before payment. state is pass, fail or unknown. reason says what stopped it, like bot_check or signin_wall. unknown with reason needs_browser means it couldn't be seen without running the page's scripts; unknown with reason turned_away means the site refused the check even as a plain browser just then, so it says nothing yet (try again later); unknown with no reason means an earlier step stopped the walk. Takes up to a minute. After a fix on the site, the next check shows whether it passes.",
      write: true,
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.growSitemap.take(`checkout:${s.id}`))
        throw new ToolError('This ran many times just now. Try again in a few minutes.');
      return runCheckout(s);
    },
  );
});
