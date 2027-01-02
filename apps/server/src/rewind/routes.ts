import { Hono } from 'hono';
import { z } from 'zod';
import { ctx } from '../api/routes';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs } from '../mcp/server';
import { atAge, nextAfter, saysOf, type FirstPage, type Rewind } from '../../../../packages/shared/src/rewind';
import { answered, LAUNCHES, openAsks, stepFor } from '../../../../packages/shared/src/launches';
import { ask, askedOf, hostOf, siteOf } from './ask';
import { firstPage, frontView, mineView, setMore, setStart } from './mine';
import { shelfSays } from './shelf';
import { readToday } from './today';

/** The owner's own screen: their site and the ones they watch, at the same age. */
export const rewindSiteRoutes = new Hono<AppEnv>();

rewindSiteRoutes.get('/:site/rewind', async (c) => {
  const { site } = await ctx(c);
  return c.json(await mineView(site));
});

rewindSiteRoutes.get('/:site/rewind/front', async (c) => {
  const { site } = await ctx(c);
  return c.json(await frontView(site));
});

/** Learn from one more website, or stop. */
rewindSiteRoutes.post('/:site/rewind/more', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const b = await readJson<{ website?: unknown; on?: unknown }>(c);
  if (b?.on !== false && !limits.growResearch.take(site.id))
    throw new HttpError(429, 'That’s a lot of websites. Try again in a few minutes.', 'slow_down');
  try {
    await setMore(site, typeof b?.website === 'string' ? b.website : '', b?.on !== false);
  } catch (e) {
    throw new HttpError(400, (e as Error).message, 'bad_site');
  }
  return c.json(await mineView(site));
});

/** The month it started, when our guess is wrong. */
rewindSiteRoutes.post('/:site/rewind/start', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const month = (await readJson<{ month?: unknown }>(c))?.month;
  try {
    await setStart(site, typeof month === 'string' && month ? month : null);
  } catch (e) {
    throw new HttpError(400, (e as Error).message, 'bad_month');
  }
  return c.json(await mineView(site));
});

// for the owner's AI

const WHAT =
  'Dates are "seen by then", from copies of the web taken about once a month: a page can be older. It shows what they built and when, not why they grew.';
const partFor = (p: Rewind['parts'][number]) => ({
  what: p.name,
  seen_by: p.at,
  months_old: p.age,
  pages_now: p.grew.at(-1)?.[1] ?? 1,
  ...(p.eg.length ? { pages: p.eg } : {}),
});

/** The stairs in words, for an AI. */
function standing(f: FirstPage) {
  if (f.is === 'reading') return { state: 'being read now: ask again in a few seconds' };
  const n = answered(f);
  const step = stepFor(n);
  return {
    ...(f.is === 'read'
      ? {}
      : {
          state:
            f.is === 'empty'
              ? 'its words are drawn in the browser and its code did not tell them, so this goes by the pages we know'
              : `${f.why ?? 'it could not be opened'} This goes by the pages we know.`,
        }),
    ...(f.drawn
      ? {
          drawn_in_the_browser:
            'Its words were read out of its code, so one may be off. People see them. A reader that runs no JavaScript, as most AI readers, gets an empty page.',
        }
      : {}),
    answers: f.asks.filter((a) => a.yours === 'said').map((a) => `${a.asks}${a.by ? ` ${a.by}` : ''}`),
    leaves_open: openAsks(f).map((a) => {
      const l = LAUNCHES.asks[a.kind]!;
      return {
        question: a.asks,
        ...(a.at ? { your_page: a.at, missing: 'a link to it on the first page' } : {}),
        launches_that_answered_it: `${l.had} of 100`,
        ...(l.grew ? { grew: `${l.grew} of 100 that answered it, ${l.alike} of 100 alike that did not` } : {}),
      };
    }),
    launches_here_grew: `${LAUNCHES.steps[step]!.grew} of 100`,
    one_step_up: `${LAUNCHES.steps[stepFor(step + 1)]!.grew} of 100`,
    note: `From ${LAUNCHES.read} small launches of ${LAUNCHES.from} to ${LAUNCHES.to}, read about a year in and looked up again two years later. It came before the growth and may not be its reason. Advise only what fits this site, and never make up a price, a number or a customer.`,
  };
}

addTools(({ tool, access }) => {
  tool(
    'rewind_website',
    {
      title: 'How any website was built, from its first day',
      description:
        "Rewinds a website through old public copies of the web (Common Crawl, 2013 to last month): when it was first seen, what its front page said each time it changed, and what it built in which order (prices, pages against rivals, free tools, guides, customer stories and so on) with real page addresses. With `website` it tells that one's story. Without it, it puts this site beside its named rivals at the same age: what each had when it was as old as this site is now, what came next, the one move to make first, and which questions of a new visitor its first page answers or leaves open today, against 7,500 real launches. A first look at a site takes 5 to 20 seconds. Changes nothing.",
    },
    {
      ...toolArgs.siteArg,
      website: z
        .string()
        .max(200)
        .optional()
        .describe('Any website to rewind, like lovable.dev. Leave it out to compare this site with its rivals.'),
      months_old: z.number().int().min(0).max(240).optional().describe('Only with `website`: what it had at this age.'),
    },
    async ({ site, website, months_old }) => {
      const { site: s } = await access(site);
      if (website) {
        const host = siteOf(website);
        if (!host) throw new Error('That does not look like a website. Try something like lovable.dev.');
        const before = askedOf(host);
        if (before?.is === 'filling') return { website: host, state: 'not_ready', say: shelfSays() };
        const now = await readToday(hostOf(website)!).then(
          (t) => ({ first_page_today: standing(firstPage(t, new Map(), false)) }),
          (e: Error) => ({ first_page_today: { state: e.message } }),
        );
        const tape = await ask(host);
        if (!tape)
          return {
            website: host,
            state: 'never_seen',
            say: 'No public copy of the web holds this website: it may be very new, or it asks not to be copied.',
            ...now,
          };
        const then = months_old === undefined ? null : atAge(tape, months_old);
        return {
          website: host,
          first_seen: tape.born,
          months_old: tape.age,
          ...now,
          front_page_said: tape.words.map((w) => ({
            seen_by: w.at,
            months_old: w.age,
            title: w.title,
            big_words: w.big,
          })),
          ...(then
            ? {
                at_that_age: { months_old, known: then.known, pages: then.pages, had: then.parts.map((p) => p.name) },
                built_next: nextAfter(tape, months_old!).slice(0, 8).map(partFor),
              }
            : { built: tape.parts.map(partFor) }),
          note: WHAT,
        };
      }
      const v = await mineView(s);
      return {
        this_site: {
          host: v.host,
          started: v.start,
          months_old: v.age,
          ...(v.known
            ? {}
            : { pages_known: 'none yet: check which of these this site already has before advising any' }),
        },
        others: v.others.map((x) =>
          x.tape
            ? {
                host: x.host,
                first_seen: x.tape.born,
                months_old: x.tape.age,
                said_at_your_age: ((w) => w && saysOf(w, x.tape!.site))(atAge(x.tape, v.age).words),
                pages_at_your_age: atAge(x.tape, v.age).pages,
              }
            : { host: x.host, state: x.is },
        ),
        make_first: v.first && {
          what: v.first.name,
          why: `${v.first.had} of ${v.others.filter((x) => x.tape).length} had it at this age, ${v.first.soon} more within a year after`,
          theirs: v.first.who.map((w) => ({ host: w.host, months_old: w.age, pages: w.eg })),
        },
        first_page_today: standing(v.front),
        moves: v.moves.map((m) => ({
          what: m.name,
          answers: m.asks,
          you_have_it: m.yours !== null,
          had_it_at_your_age: m.had,
          within_a_year_after: m.soon,
        })),
        note: WHAT,
      };
    },
  );
});
