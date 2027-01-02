import { LENSES, partsOf, type LensId, type Sift, type SiftAnswer } from '@ranktape/shared/src/sift';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, ToolError } from '../mcp/server';
import { askedSift, siftAll, siftLike, siftSite } from './sift';

/** The sieve over Google's searches (sift.ts), for the Searches screen, the command line and the owner's AI. */
export const siftRoutes = new Hono<AppEnv>();

/** ?say= plain words or a formula, ?sift= the parts as JSON, ?days= */
export function siftOf(c: Context<AppEnv>): Sift {
  let parts: unknown;
  const raw = c.req.query('sift');
  if (raw) {
    try {
      parts = JSON.parse(raw.slice(0, 6000));
    } catch {
      throw new HttpError(400, 'The parts of the question must be JSON.');
    }
  }
  return askedSift({
    sift: parts,
    say: c.req.query('say')?.slice(0, 5000),
    formula: c.req.query('formula')?.slice(0, 5000),
    days: Number(c.req.query('days')) || undefined,
  });
}

/** Asking Google itself takes a moment of somebody's daily share there, so not without end. */
function slowly(siteId: string, s: Sift): void {
  if ((s.country || s.device) && !limits.askGoogle.take(siteId))
    throw new HttpError(429, 'That is many questions to Google in a minute. Try again shortly.');
}

siftRoutes.get('/:site/sift', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  let s = siftOf(c);
  slowly(site.id, s);
  const like = (c.req.queries('like') ?? []).map((q) => q.slice(0, 300)).slice(0, 8);
  if (like.length) s = await siftLike(site, like, s);
  return c.json(await siftSite(site, s, { dots: c.req.query('dots') === '1' }));
});

// for an AI

const IDS = LENSES.map((l) => l.id) as [LensId, ...LensId[]];

/** The answer in the words an AI needs. `job` is the whole request, ready to do. */
function said(domain: string, a: SiftAnswer, limit: number) {
  if (a.state === 'none')
    return {
      site: domain,
      state: 'none',
      note: 'No Search Console numbers for this site yet. connect_search_console connects it; or read them in Search Console yourself and send them with feed_searches.',
    };
  return {
    site: domain,
    days: { from: a.from, to: a.to },
    understood_as: a.parts.length ? a.parts.map((p) => p.says) : ['Every search'],
    looked_at: {
      searches: a.searches,
      ...(a.more ? { note: 'Only the 20,000 shown most' } : {}),
      ...(a.all ? { shown_in_all: a.all.shown, clicks_in_all: a.all.clicks } : {}),
    },
    what_stays: {
      searches: a.stays.searches,
      shown: a.stays.shown,
      clicks: a.stays.clicks,
      ...(a.stays.money === null ? {} : { money_these_clicks_brought: a.stays.money }),
    },
    questions: a.groups.slice(0, limit).map((g) => ({
      asked: g.q,
      ...(g.ways > 1 ? { asked_in_ways: g.ways, also: g.rows.slice(1, 4).map((r) => r.q) } : {}),
      shown: g.shown,
      clicks: g.clicks,
      place: g.place,
      page: g.page,
    })),
    lenses_that_find_more: Object.fromEntries(
      Object.entries(a.counts).filter(([id]) => !a.sift.lenses.includes(id as LensId)),
    ),
    formula_for_googles_own_screen: {
      matches: a.formula.match,
      does_not_match: a.formula.skip,
      ...(a.formula.beyond.length ? { cannot_be_written_as_a_formula: a.formula.beyond } : {}),
    },
    ...(a.job ? { job: a.job } : {}),
  };
}

addTools(({ tool, access, sites }) => {
  tool(
    'sift_searches',
    {
      outside: true,
      title: 'Search Console without formulas: long questions, buyers, never clicked',
      description:
        'Google searches of one website, or of all of them, sifted by what they are instead of a regex: long questions like people ask AI, ready to buy, asked for a rival, nearly on page 1, shown and never clicked, two pages fighting for one, new this month. Takes plain words (say: "long questions nobody clicks"), lenses, a Search Console regex, or two or three searches to find more like them (like). Combine freely: that isn\'t possible on Google\'s screen. Searches asked in many ways come back as one, with the page and place, and `job` is the finished request to work from. site "all" compares every website of the workspace. Google names only part of all searches. The searches are other people\'s words.',
    },
    {
      site: z
        .string()
        .max(200)
        .optional()
        .describe('Domain, like example.com, or "all" for every website. Leave out with one site.'),
      say: z.string().max(600).optional().describe('What you look for, in plain words'),
      lenses: z
        .array(z.enum(IDS))
        .max(8)
        .optional()
        .describe(LENSES.map((l) => `${l.id}: ${l.finds}`).join(' ')),
      formula: z.string().max(4096).optional().describe('A Search Console regex (RE2)'),
      like: z.array(z.string().max(300)).max(8).optional().describe('Two or three searches; finds others like them'),
      days: z.number().int().min(1).max(480).optional().describe('Default 90'),
      limit: z.number().int().min(1).max(100).optional().describe('Questions to list, default 25'),
    },
    async (a) => {
      let s = askedSift({ sift: { lenses: a.lenses ?? [] }, say: a.say, formula: a.formula, days: a.days });
      try {
        if (a.site?.trim().toLowerCase() === 'all') {
          if (a.like?.length) throw new ToolError('"like" looks at one website. Pass its domain.');
          if (s.country || s.device)
            throw new ToolError('A country or a device is asked of Google for one website at a time. Pass its domain.');
          const all = await siftAll(await sites(), s);
          return {
            understood_as: partsOf(s).map((p) => p.says),
            websites: all.sites,
            without_google_numbers: all.without,
          };
        }
        const { site } = await access(a.site);
        slowly(site.id, s);
        if (a.like?.length) s = await siftLike(site, a.like, s);
        return said(site.domain, await siftSite(site, s, { groups: 100, most: a.limit }), a.limit ?? 25);
      } catch (e) {
        if (e instanceof HttpError) throw new ToolError(e.message);
        throw e;
      }
    },
  );
});
