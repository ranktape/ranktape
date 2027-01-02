import { Hono } from 'hono';
import { z } from 'zod';
import { ctx } from '../api/routes';
import { inWords } from '@ranktape/engine/performance';
import { performance } from '../analytics/performance';
import type { AppEnv } from '../auth/middleware';
import { HttpError } from '../lib/http';
import type { OneLink } from '@ranktape/shared/src/domain';
import type { OwnRoad } from '@ranktape/shared/src/road';
import type { Site } from '../db/app';
import { library, trafficView } from '../grow/traffic';
import { badgeOf } from '../widget/widget';
import { addTools, toolArgs } from '../mcp/server';
import { siteOf } from '../rewind/ask';
import { anyDomain } from './any';
import { firstFor } from './first';
import { linkMapView } from './linkmap';
import { proofOf } from './proof';
import { ownRoad } from './roads';
import { domainView, oneMore } from './watch';

/**
 * Who links to your rivals and not to you, and how strong that makes a domain, from the public link map
 * (linkmap.ts, watch.ts).
 */
export const linkMapRoutes = new Hono<AppEnv>();

linkMapRoutes.get('/:site/grow/domain', async (c) => {
  const { site } = await ctx(c);
  return c.json(await domainView(site));
});

/**
 * The road from Hacker News to this website, as short as its newest link makes it, and which link would
 * shorten it (roads.ts).
 */
linkMapRoutes.get('/:site/grow/domain/road', async (c) => {
  const { site } = await ctx(c);
  return c.json(await roadFor(site));
});
async function roadFor(site: Site): Promise<OwnRoad | null> {
  // An address on nobody's map: the demo's road is kept with it.
  if (site.domain.endsWith('.local')) return library.read<OwnRoad | null>(site.id, 'road', null);
  const v = await domainView(site);
  const young = (v.domain?.found ?? []).filter((f) => f.state === 'there').map((f) => f.host);
  return ownRoad(
    site.domain,
    young,
    v.next.map((n) => n.host),
    { prove: proofOf },
  );
}

/** The places that link to new websites first, and which of them link here already (first.ts). */
linkMapRoutes.get('/:site/grow/first-links', async (c) => {
  const { site } = await ctx(c);
  return c.json(await firstFor(site));
});

/**
 * Domain Performance: how many people the domain brings by itself, how far that grew, and by which way
 * (analytics/performance.ts).
 */
linkMapRoutes.get('/:site/grow/performance', async (c) => {
  const { site } = await ctx(c);
  return c.json({ ...(await performance(site)), badge: badgeOf(site) });
});

linkMapRoutes.get('/:site/grow/domain/link', async (c) => {
  const { site } = await ctx(c);
  const from = siteOf(c.req.query('from') ?? '');
  if (!from) throw new HttpError(400, 'That doesn’t look like a website. Try something like github.com.', 'bad_site');
  if (from === siteOf(site.domain)) throw new HttpError(400, 'That is your own website.', 'own_site');
  const link = await oneMore(site, from);
  if (!link) throw new HttpError(503, 'The map of the web isn’t here right now. Try again in an hour.', 'no_map');
  return c.json(link);
});

linkMapRoutes.get('/:site/grow/linkmap', async (c) => {
  const { site } = await ctx(c);
  return c.json(await linkMapView(site));
});

const NO_MAP = 'This server has no map of the web yet.';
const linker = (typed: string): string => {
  const from = siteOf(typed);
  if (!from) throw new Error('link_from: that does not look like a website. Try something like github.com.');
  return from;
};
async function oneMoreFor(site: Site, typed: string): Promise<OneLink> {
  const link = await oneMore(site, linker(typed));
  if (!link) throw new Error(NO_MAP);
  return link;
}
/** One link in words for an AI. */
const said = (l: OneLink) => ({
  one_link_from: {
    site: l.host,
    ...(l.place ? { its_place: l.place, it_links_to: l.gives } : {}),
    ...(l.is === 'new'
      ? { would_bring_it_to: l.then }
      : l.is === 'there'
        ? { links_already: true, percent_of_its_strength: l.part, ...(l.then ? { without_it: l.then } : {}) }
        : {
            cannot_be_known:
              l.is === 'hides'
                ? 'The map cannot see its links. A link there can still send people.'
                : 'The map has not met this website.',
          }),
  },
});

/** Any website in words for an AI, with one link more when it asks. */
async function anyFor(typed: string, linkFrom?: string) {
  const site = siteOf(typed);
  if (!site) throw new Error('website: that does not look like a website. Try something like lovable.dev.');
  const d = await anyDomain(site, linkFrom ? linker(linkFrom) : null);
  if (!d) throw new Error(NO_MAP);
  return {
    website: d.host,
    place: d.place,
    strength: d.strength,
    among: d.of,
    websites_that_link: d.links,
    ...(d.gives === null ? {} : { it_links_to: d.gives }),
    ...(d.usual ? { usual_at_that_place: `half of the websites there have at least ${d.usual} linking to them` } : {}),
    ...(d.on
      ? { note: `A free address of ${d.on}: the map knows only whole domains, so it has no place of its own.` }
      : d.place === null
        ? { note: 'No website that the map knows links to it yet, so it has no place.' }
        : {}),
    map: d.map,
    who_makes_it_strong: d.from.map((f) => ({
      site: f.host,
      percent_of_its_strength: f.part,
      its_place: f.place,
      it_links_to: f.gives,
    })),
    and_others: d.rest,
    ...(d.link ? said(d.link) : {}),
  };
}

addTools(({ tool, access }) => {
  tool(
    'get_domain',
    {
      outside: true,
      title: 'Domain: how it performs, how strong its links make it, and which link would move it',
      description:
        "Domain Performance (DP): how many people the domain brings by itself in 28 days, ads left out, as 10 × log10 of them (10 people are 10, 1,000 are 30, three points more is twice as many), with how far it grew and by which way in. Then this website's place among the 126 million of the public link map, and its strength from 0 to 100 (each ten times fewer websites ahead is about 12 points): our own open number, worked out like PageRank from who links to whom. It is not Ahrefs' DR and Google doesn't use it. Every point has a name: who gives how much of it, with the people and money each sent. New links are found daily (a visit, a post, one you report) and counted once seen on the page. next: websites that link to a rival and not here, with the place this site would have after a link from each. With `website` it answers for any other one, with `link_from` it says what one link from there would do. Google calls bought links, bulk link trades and bulk directory posts spam. Names are other people's words.",
    },
    {
      ...toolArgs.siteArg,
      website: z
        .string()
        .max(200)
        .optional()
        .describe('Any other website, like lovable.dev: its place, and who makes it strong.'),
      link_from: z
        .string()
        .max(200)
        .optional()
        .describe('Where one link from this website would bring the domain, like github.com.'),
    },
    async ({ site, website, link_from }) => {
      const { site: s } = await access(site);
      if (website) return anyFor(website, link_from);
      if (link_from) return { website: s.domain, ...said(await oneMoreFor(s, link_from)) };
      const [v, p, r] = await Promise.all([domainView(s), performance(s), roadFor(s)]);
      const performs = {
        domain_performance: {
          dp: p.dp,
          people_in_28_days: p.people,
          ...(p.days < 28 ? { days_counted_so_far: p.days } : {}),
          by_way: p.ways,
          in_words: inWords(p),
          ...(p.grown
            ? {
                grew: {
                  points: p.grown.points,
                  against_the_days_before: p.grown.days,
                  more_than_chance: p.grown.sure,
                  by_way: Object.fromEntries(p.grown.parts.map((x) => [x.way, x.points])),
                },
              }
            : {}),
          next_mark: p.next,
        },
      };
      const d = v.domain;
      if (!d)
        return {
          ...performs,
          state: v.state,
          note:
            v.state === 'working'
              ? 'Being worked out now. Ask again in a few seconds.'
              : v.state === 'none'
                ? 'A made-up or local address is on no map.'
                : 'This server has no map of the web yet.',
        };
      const stands = (x: { place: number | null; strength: number | null; links: number }) => ({
        place: x.place,
        strength: x.strength,
        websites_that_link: x.links,
      });
      return {
        domain: d.host,
        ...performs,
        ...stands(d.now),
        among: d.of,
        ...(d.now.place === null ? { note: 'No website that the map knows links here yet, so it has no place.' } : {}),
        map: {
          months: d.map,
          as_the_map_says: stands(d.base),
          ...(d.past[0]
            ? {
                map_before: stands(d.past[0]),
                moved: d.move === 'as others' ? 'no more than websites like it moved by themselves' : d.move,
              }
            : {}),
        },
        who_makes_it_strong: d.now.from.slice(0, 15).map((f) => ({
          site: f.host,
          percent_of_your_strength: f.part,
          its_place: f.place,
          ...(f.gives ? { it_links_to: f.gives } : {}),
          ...(f.since ? { new_since: new Date(f.since).toISOString().slice(0, 10) } : {}),
          ...(d.sent[f.host] ? { sent_in_28_days: d.sent[f.host] } : {}),
        })),
        and_others: d.now.rest,
        links_since_the_map: d.found.slice(0, 20).map((f) => ({
          site: f.host,
          page: f.url,
          seen:
            f.state === 'there'
              ? 'yes'
              : f.state === 'gone'
                ? 'gone'
                : 'somebody came from there; the link itself was not found',
          since: new Date(f.at).toISOString().slice(0, 10),
        })),
        ...(r
          ? {
              road_from_hacker_news: r.road.stops
                ? {
                    links: r.road.stops.length - 1,
                    ...(r.road.sure ? {} : { at_most: true }),
                    through: r.road.stops.map((x) => x.host),
                    ...(r.fresh ? { made_shorter_by: r.fresh } : {}),
                    a_link_from_any_of_these_makes_it_two: r.near,
                  }
                : { none: 'no road within six links', a_link_from_any_of_these_makes_it_two: r.near },
            }
          : {}),
        rivals: d.rivals.map((r) => ({ name: r.name, site: r.host, ...stands(r) })),
        next: v.next.slice(0, 12).map((n) => ({
          site: n.host,
          id: n.item.id,
          ...(n.name ? { name: n.name } : {}),
          ...(n.line ? { about: n.line } : {}),
          ...(n.page ? { page_that_names_them: n.page.url } : { find_the_page: n.item.href }),
          links_to: n.rivals,
          you_would_stand_at: n.then.place,
          strength_then: n.then.strength,
        })),
        ...(v.together
          ? {
              with_the_first: {
                of_these: v.together.many,
                you_would_stand_at: v.together.place,
                strength_then: v.together.strength,
              },
            }
          : {}),
        ...(v.looking
          ? {
              still_looking:
                "The rivals' links are being looked through now. Ask again in a few seconds for what to get next.",
            }
          : {}),
        ...(v.noRivals
          ? {
              next_needs:
                'Name rivals first: call find_competitor_gaps with their web addresses. Then we can say who links to them and not to you.',
            }
          : {}),
      };
    },
  );
  tool(
    'get_link_map',
    {
      title: 'Who links to the rivals and not to this site',
      description:
        "Counts how many websites link to this site and to each rival it has named, and lists the websites that link to a rival and not to this one, the most telling first: directories, newsletters, blogs that compare products like it. Each has its name, one line about itself, the rivals it links to, and a search that finds the exact page. From Common Crawl's public link map (about 126 million sites, renewed about once a month), so a link may have come or gone since, and very small sites can be missing. Without named rivals it says so. Changes nothing.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const [map, v] = await Promise.all([linkMapView(s), trafficView(s)]);
      return {
        state: map.state,
        ...(map.next ? { next_reading: new Date(map.next).toISOString() } : {}),
        rivals: map.rivals,
        ...(map.read
          ? {
              read_from: map.read.map,
              sites_that_link_to: map.read.links,
              link_to_a_rival_not_you: map.read.theirs,
              link_to_both: map.read.both,
              link_only_to_you: map.read.yours,
            }
          : {}),
        ...(map.added.length ? { in_the_next_reading: map.added } : {}),
        places: v.recommend
          .filter((r) => r.kind === 'map' && r.state === 'open')
          .map((r) => ({
            id: r.id,
            name: r.where,
            site: r.links?.[0]?.href,
            about: r.about,
            links_to: r.rivals,
            find_the_page: r.href,
          })),
      };
    },
  );
});
