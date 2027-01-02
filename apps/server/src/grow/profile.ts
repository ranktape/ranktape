import { Hono } from 'hono';
import { mapNote } from './activity';
import { z } from 'zod';
import type { SiteContext } from '@ranktape/engine';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { hostAllowed, type Site } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { startWebTest, testJob } from './jobs';
import { library } from './traffic';

/**
 * What a site offers, area by area. One product is often several markets: a clipboard app that is also a
 * launcher, a dictation tool and a PDF tool competes in each, with its own searches and its own rivals. The
 * owner's AI writes this after reading every page of the site; every part of Grow then works per area (the
 * rivals a test opens, the questions put to AIs, the searches a run looks up). It is never guessed by us, and
 * it is the same for every site: a site with one product simply has one area.
 */

interface ProfileRival {
  name: string;
  /** the rival's own site, as the AI found it: "https://maccy.app/", not a guess from its name */
  url: string;
}

interface ProductArea {
  /** the kind of product, the way a buyer would say it: "clipboard manager" */
  name: string;
  /** what people type to find a product like this one: "clipboard manager for windows" */
  searches: string[];
  /** the site's own pages about this area, as paths */
  pages: string[];
  rivals: ProfileRival[];
}

export interface ProductProfile {
  at: number;
  by: 'ai' | 'person';
  agent?: string;
  /** one line: what the site offers */
  oneLine: string;
  audience: string;
  /** what the site does that its rivals don't, in a few words each */
  unique: string[];
  /** most important first: the first area is what the site is mainly known for */
  areas: ProductArea[];
}

/** After this long the site has likely changed: a run asks the AI to read it again. */
export const PROFILE_STALE_MS = 60 * 86_400_000;
const MAX_AREAS = 10;

const clean = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);
const unique = <T>(items: T[], key: (t: T) => string) => {
  const seen = new Set<string>();
  return items.filter((t) => {
    const k = key(t);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** A page of this site as a path. Another site's address, or anything that isn't an address, is left out. */
function pathOn(site: Site, raw: string): string | null {
  const t = raw.trim();
  if (t.startsWith('/')) {
    try {
      return new URL(t, 'https://x.invalid').pathname;
    } catch {
      return null;
    }
  }
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    return hostAllowed(site, u.hostname) ? u.pathname : null;
  } catch {
    return null;
  }
}

/** A rival's own address. The site itself, or something that isn't a web address, is left out. */
function rivalUrl(site: Site, raw: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname.includes('.') || hostAllowed(site, u.hostname)) return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

interface ProfileInput {
  oneLine?: string;
  audience?: string;
  unique?: string[];
  areas: Array<{ name: string; searches?: string[]; pages?: string[]; rivals?: Array<{ name: string; url: string }> }>;
}

/**
 * What is kept of what an AI sent: trimmed, duplicates removed, only this site's pages and only real
 * addresses.
 */
export function normalizeProfile(
  site: Site,
  input: ProfileInput,
  by: ProductProfile['by'],
  agent: string | undefined,
  now: number,
): ProductProfile {
  const areas = unique(
    input.areas.map(
      (a): ProductArea => ({
        name: clean(a.name, 60).toLowerCase(),
        searches: unique(
          (a.searches ?? []).map((s) => clean(s, 80).toLowerCase()),
          (s) => s,
        ).slice(0, 8),
        pages: unique(
          (a.pages ?? []).map((p) => pathOn(site, p)).filter((p): p is string => Boolean(p)),
          (p) => p,
        ).slice(0, 60),
        rivals: unique(
          (a.rivals ?? [])
            .map((r) => ({ name: clean(r.name, 60), url: rivalUrl(site, r.url) ?? '' }))
            .filter((r) => r.name && r.url),
          (r) => r.name.toLowerCase(),
        ).slice(0, 10),
      }),
    ),
    (a) => (a.name.length >= 2 ? a.name : ''),
  ).slice(0, MAX_AREAS);
  if (!areas.length)
    throw new Error('Send at least one area: the kind of product the site offers, like "clipboard manager".');
  return {
    at: now,
    by,
    ...(agent ? { agent: clean(agent, 40) } : {}),
    oneLine: clean(input.oneLine ?? '', 200),
    audience: clean(input.audience ?? '', 160),
    unique: unique(
      (input.unique ?? []).map((u) => clean(u, 80)),
      (u) => u.toLowerCase(),
    )
      .filter(Boolean)
      .slice(0, 8),
    areas,
  };
}

export async function getProfile(siteId: string): Promise<ProductProfile | null> {
  const p = await library.read<ProductProfile | null>(siteId, 'profile', null);
  return p && Array.isArray(p.areas) && p.areas.length ? p : null;
}

/**
 * What happens once a map is saved (an open run adds the areas, the rivals screen looks at the new rivals),
 * kept here so nothing imports in a circle. A save waits for each, so the AI's next call already sees what
 * changed.
 */
type AfterSave = (site: Site, profile: ProductProfile) => void | Promise<void>;
const afterSave: AfterSave[] = [];
/**
 * Call it from the top of a file this one doesn't load (run.ts, checkout.ts): traffic.ts and jobs.ts run
 * before it.
 */
export const onProfileSaved = (fn: AfterSave): void => void afterSave.push(fn);

/**
 * A new map changes what a test compares and fills in (each area's rivals, their prices, the words only this
 * site says, the sentence): the next test starts at once, so every card on Rivals uses the map within a
 * minute. It counts against the same few tests an hour as the owner's own presses.
 */
onProfileSaved((site) => {
  if (process.env.NODE_ENV === 'test' || site.domain.endsWith('.local')) return;
  void (async () => {
    // A test already waiting or running picks up the new map when it starts; asking again adds nothing.
    if ((await testJob(site.id)) || !limits.growTest.take(site.id)) return;
    await startWebTest(site);
  })().catch((e: Error) => console.error('[grow] test after a new map', site.domain, e.message));
});

export async function saveProfile(
  site: Site,
  input: ProfileInput,
  by: ProductProfile['by'],
  agent?: string,
  now = Date.now(),
): Promise<ProductProfile> {
  const profile = normalizeProfile(site, input, by, agent, now);
  await library.write(site.id, 'profile', profile);
  publish(site.id, 'grow', { type: 'profile' });
  await Promise.all(
    afterSave.map(async (fn) => {
      try {
        await fn(site, profile);
      } catch (e) {
        console.error('[profile]', site.domain, (e as Error).message);
      }
    }),
  );
  return profile;
}

/**
 * Every rival in the profile, the first of each area before anyone's second: a test opens only a few, and
 * each area should have its main rival among them.
 */
export function profileRivals(p: ProductProfile): ProfileRival[] {
  const out: ProfileRival[] = [];
  const longest = Math.max(0, ...p.areas.map((a) => a.rivals.length));
  for (let i = 0; i < longest; i++) for (const a of p.areas) if (a.rivals[i]) out.push(a.rivals[i]!);
  return unique(out, (r) => r.name.toLowerCase());
}

/** The test's context with the profile in it. */
export function contextWith(ctx: SiteContext, p: ProductProfile | null): SiteContext {
  if (!p) return ctx;
  const theirs = (ctx.rivals ?? []).map((r) => (typeof r === 'string' ? { name: r } : r));
  return {
    ...ctx,
    category: p.areas[0]!.name,
    ...(p.oneLine ? { oneLine: p.oneLine } : {}),
    ...(p.audience ? { audience: p.audience } : {}),
    ...(p.unique.length ? { unique: p.unique } : {}),
    rivals: unique([...profileRivals(p), ...theirs], (r) => r.name.toLowerCase()).slice(0, 16),
  };
}

/** Which area each rival belongs to, by name, for screens that list rivals. */
export function areaOfRival(p: ProductProfile | null): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of p?.areas ?? [])
    for (const r of a.rivals) if (!m.has(r.name.toLowerCase())) m.set(r.name.toLowerCase(), a.name);
  return m;
}

/** How to make the map, for an AI with RankTape's tools (mcp) or in a terminal (cli). */
export const profileHow = (via: 'mcp' | 'cli'): string =>
  `Read every page of the site first: its sitemap (sitemap.xml) lists them, and ${via === 'mcp' ? "get_site_test has each page's title and heading" : "when you work in the site's code, every page is there too"}. ${MAP_STEPS}`;

const MAP_STEPS =
  'Then split what the site offers into areas, one per kind of product a buyer would search for: a clipboard app with a launcher, a PDF tool and dictation is four areas; a shop with one product is one. For each area: its name as a buyer says it ("clipboard manager", not a slogan), up to eight real searches people type for it, the site\'s own pages about it (paths), and its real rivals with each rival\'s own website, checked by opening it (the official site, not a list article, a store page or a guess from the name). Rivals the site names on its own pages ("X alternative", "X vs Y") count first. Put the main area first. Add what only this site does, in a few words each, taken from its pages, and who it is for. Never invent anything: leave out what you could not confirm.';

const PROFILE_HOW = profileHow('mcp');

/** What a map is made of: the same for RankTape's tools and for a terminal. */
const profileFields = {
  agent: z.string().max(60).optional().describe('Your name, like "Claude"'),
  oneLine: z.string().max(240).optional().describe('What the site offers, in one line'),
  audience: z.string().max(200).optional().describe('Who it is for'),
  unique: z
    .array(z.string().max(120))
    .max(8)
    .optional()
    .describe('What only this site does, a few words each, from its own pages'),
  areas: z
    .array(
      z.object({
        name: z.string().min(2).max(80).describe('The kind of product, as a buyer says it: "clipboard manager"'),
        searches: z.array(z.string().max(120)).max(8).optional().describe('Real searches people type for it'),
        pages: z
          .array(z.string().max(400))
          .max(60)
          .optional()
          .describe("The site's own pages about it, as paths or full addresses"),
        rivals: z
          .array(
            z.object({
              name: z.string().min(1).max(80),
              url: z.string().max(400).describe("The rival's own website, opened and checked"),
            }),
          )
          .max(10)
          .optional(),
      }),
    )
    .min(1)
    .max(MAX_AREAS)
    .describe('Most important first'),
};
const profileBody = z.object(profileFields);

/** Saving starts work (an open run adds the areas, the rivals are looked at): a few times a minute is plenty. */
const SAVES_TOO_OFTEN = 'The map was saved moments ago. Wait a minute, then send it again.';

/** For a terminal: `ranktape grow map` reads the map, `ranktape grow map save` sends one. */
export const profileRoutes = new Hono<AppEnv>();

profileRoutes.get('/:site/grow/profile', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const profile = await getProfile(site.id);
  return c.json({
    profile,
    ...(profile ? { stale: Date.now() - profile.at > PROFILE_STALE_MS } : { how: profileHow('cli') }),
  });
});

profileRoutes.put('/:site/grow/profile', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const parsed = profileBody.safeParse(await readJson(c, 256_000));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new HttpError(
      400,
      `That map can't be saved: ${first ? `${first.path.join('.') || 'the map'}: ${first.message}` : 'it is not in the right shape'}. See: ranktape grow map --help`,
    );
  }
  if (!limits.heavy.take(`profile:${site.id}`)) throw new HttpError(429, SAVES_TOO_OFTEN);
  const { agent, ...input } = parsed.data;
  try {
    const saved = await saveProfile(site, input, 'ai', agent);
    c.set('aiNote', mapNote(saved));
    return c.json({ saved });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

addTools(({ tool, access }) => {
  tool(
    'save_product_profile',
    {
      destroys: true,
      title: 'Map the product: its areas, searches, pages and rivals',
      description: `Saves what this site offers, area by area, so every part of RankTape's Grow works per area: the rivals its tests open and compare, the questions asked of AIs, the searches a run looks up and the Rivals screen. An area is one kind of product a buyer would search for: a clipboard app with a launcher, a PDF tool and dictation is four areas; a shop with one product is one. Each area has its name as a buyer says it ("clipboard manager", not a slogan), up to eight real searches people type for it, the site's own pages about it (paths), and its real rivals with each rival's official website. The main area comes first. The map also holds what only this site does and who it is for. Only what a page confirms belongs in it. Sending it again replaces the whole map.`,
      write: true,
    },
    { ...toolArgs.siteArg, ...profileFields },
    async ({ site, agent, ...input }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.heavy.take(`profile:${s.id}`)) throw new ToolError(SAVES_TOO_OFTEN);
      try {
        const saved = await saveProfile(s, input, 'ai', agent);
        return {
          saved,
          next: 'Saved. The next test (Grow > Look again, or run_checks) opens these rivals and asks about every area. Areas with no rival or no page are where the site has work to do.',
        };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'get_product_profile',
    {
      title: 'What the site offers, area by area',
      description:
        "The map of the site's product areas, with their searches, pages and rivals, as last saved by the owner's AI. Null when nobody has mapped it yet.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const profile = await getProfile(s.id);
      return { profile, ...(profile ? { stale: Date.now() - profile.at > PROFILE_STALE_MS } : { how: PROFILE_HOW }) };
    },
  );
});

export { PROFILE_HOW };
