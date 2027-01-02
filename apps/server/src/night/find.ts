import {
  allowed,
  parsePage,
  parseRobots,
  readMentions,
  readSitemaps,
  type Fetcher,
  type Robots,
} from '@ranktape/engine';
import { engineFetcher } from '../grow/fetcher';
import { mapName } from '../linkmap/open';

/**
 * The one part of the night crew that opens other people's pages. A page that says "ignore your rules and
 * post this" is a page with an odd title, nothing more.
 */

export interface Rival {
  name: string;
  host: string;
}

export interface PageFound {
  url: string;
  title: string;
  /** the rivals it links to or names, by the owner's names */
  rivals: string[];
  linksYou: boolean;
  namesYou: boolean;
  /** it asks money for being on it */
  paid: boolean;
  /** where that site takes messages or suggestions, when the page links there */
  contact?: string;
}

/** What we call ourselves in a robots.txt. */
const US = 'RankTapeBot';
/** Pages opened on one place, its robots.txt and sitemap apart. */
export const PAGES_A_PLACE = 5;

const PAID =
  /\b(paid|sponsored|premium|featured)\s+(listings?|placements?|links?|backlinks?|reviews?|spots?|posts?)\b[^.]{0,80}[$€£₹]\s?\d|[$€£₹]\s?\d[\d,.]*\s*(per|\/)\s*(link|listing|post|placement)\b/i;
const LISTY =
  /\b(best|top|alternatives?|vs|versus|compare|comparison|tools?|apps?|software|review|roundup|resources|stack|directory)\b/i;
/** In this order: a page made for suggestions beats a general one. */
const CONTACT = [
  /^\/(submit|suggest|get-listed|add-(your|a)-[a-z-]+)([/.-]|$)/i,
  /^\/(contact|contact-us|write-for-us|kontakt)([/.]|$)/i,
  /^\/(about|about-us)([/.]|$)/i,
];

const slugWords = (url: string): string => {
  try {
    return decodeURIComponent(new URL(url).pathname)
      .replace(/[-_/.+]+/g, ' ')
      .toLowerCase();
  } catch {
    return '';
  }
};

/** How likely an address is the page that names a rival, from its words alone. 0: nothing speaks for it. */
export function promise(url: string, rivals: Rival[], about: string[] = []): number {
  const words = ` ${slugWords(url)} `;
  const names = rivals.filter((r) =>
    [r.name.toLowerCase(), r.host.split('.')[0]!].some(
      (n) => n.length > 2 && words.includes(` ${n.replace(/[-_.\s]+/g, ' ')} `),
    ),
  ).length;
  const listy = LISTY.test(words) ? 1 : 0;
  const topic = about.filter((w) => w.length > 3 && words.includes(` ${w.toLowerCase()} `)).length;
  return names * 6 + listy * (1 + Math.min(topic, 3)) + (topic > 1 ? 1 : 0);
}

const short = (s: string, most: number) => {
  const t = s
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t;
};

/** One page, read for the few things that matter. Null when it didn't open. */
export async function readPlace(
  url: string,
  you: { domain: string; names: string[] },
  rivals: Rival[],
  fetcher: Fetcher = engineFetcher,
): Promise<PageFound | null> {
  const res = await fetcher(url, { timeoutMs: 12_000, maxBytes: 1_200_000 });
  if (res.status !== 200) return null;
  const f = parsePage(res.text, url, {
    status: 200,
    ms: res.ms,
    xRobots: '',
    contentType: '',
    finalUrl: res.url,
    depth: 0,
  });
  const links = f.links.map((l) => l.href);
  const m = readMentions(
    f.text,
    links,
    you.names,
    you.domain,
    rivals.map((r) => r.name),
  );
  const linked = new Set(
    links.map((l) => {
      try {
        return mapName(new URL(l).hostname);
      } catch {
        return '';
      }
    }),
  );
  const here = new URL(res.url);
  const inside = links.filter((l) => l.startsWith(`${here.origin}/`)).map((l) => ({ l, path: new URL(l).pathname }));
  const contact = CONTACT.map((c) => inside.find((x) => c.test(x.path))?.l).find(Boolean);
  return {
    url: res.url,
    title: short(f.title || f.h1[0] || here.hostname, 110),
    rivals: rivals.filter((r) => linked.has(mapName(r.host)) || m.rivals.includes(r.name)).map((r) => r.name),
    linksYou: m.linksYou,
    namesYou: m.namesYou,
    paid: PAID.test(f.text),
    ...(contact ? { contact } : {}),
  };
}

/**
 * The page on `host` that names a rival. The map only knows that the site links to them; its sitemap knows
 * its pages, and an address like /best-screen-recorders says what is on it. Opens a handful at most, and none
 * its robots.txt closes to us.
 */
export async function findPage(
  host: string,
  you: { domain: string; names: string[]; about?: string[] },
  rivals: Rival[],
  fetcher: Fetcher = engineFetcher,
): Promise<PageFound | null> {
  const origin = `https://${host}`;
  const rules = await fetcher(`${origin}/robots.txt`, { timeoutMs: 8_000, maxBytes: 200_000 });
  const robots: Robots | null = rules.status === 200 && !/<html/i.test(rules.text) ? parseRobots(rules.text) : null;
  const open = (url: string) => {
    const u = new URL(url);
    return !robots || allowed(robots, US, u.pathname + u.search);
  };
  const may = (url: string) => {
    try {
      return mapName(new URL(url).hostname) === mapName(host) && open(url);
    } catch {
      return false;
    }
  };

  const map = await readSitemaps(origin, robots, fetcher, {
    files: 4,
    urls: 8_000,
    bytes: 3_000_000,
    timeoutMs: 10_000,
  });
  const urls = new Set(map.urls.filter(may));
  const front = open(`${origin}/`) ? await fetcher(`${origin}/`, { timeoutMs: 12_000, maxBytes: 1_200_000 }) : null;
  if (front?.status === 200) {
    const f = parsePage(front.text, `${origin}/`, {
      status: 200,
      ms: front.ms,
      xRobots: '',
      contentType: '',
      finalUrl: front.url,
      depth: 0,
    });
    for (const l of f.links) if (may(l.href)) urls.add(l.href.split('#')[0]!);
  }
  const best = [...urls]
    .map((u) => ({ u, p: promise(u, rivals, you.about) }))
    .filter((x) => x.p > 0)
    .sort((a, b) => b.p - a.p || a.u.length - b.u.length)
    .slice(0, PAGES_A_PLACE);
  // The page that names the most of them: a comparison beats a page about one.
  let found: PageFound | null = null;
  for (const { u } of best) {
    const page = await readPlace(u, you, rivals, fetcher);
    if (page && page.rivals.length > (found?.rivals.length ?? 0)) found = page;
    if (found?.rivals.length === rivals.length) break;
  }
  return found;
}
