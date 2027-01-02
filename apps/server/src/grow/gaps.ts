import {
  allowed,
  askSearchBox,
  makeSuggester,
  parseRobots,
  pool,
  readSitemaps,
  rivalGaps,
  sayable,
  type Fetcher,
  type Report,
  type RivalGaps,
  type RivalSite,
  type Robots,
} from '@ranktape/engine';
import type { Site } from '../db/app';
import { ROBOT_NAMES } from '../growth/safe-fetch';

/**
 * What competitors have pages for, and this site doesn't.
 *
 * A competitor's sitemap is the list of pages it wants search engines to find. The engine compares the lists
 * with the owner's pages.
 *
 * It says which pages are there. It can't say how many people they bring, and never does.
 */

export interface Competitor {
  name: string;
  host: string;
}

export interface SavedGaps {
  at: number;
  /** named for this by the owner or their AI. Empty: the ones the last test found are used. */
  given: Competitor[];
  result: RivalGaps;
}

export const MOST_COMPETITORS = 5;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,23}$/;

/**
 * "acme.com", "www.acme.com" and "https://acme.com/pricing" are all the site acme.com. Null when it isn't a
 * site's address.
 */
export function competitorHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (!s || s.length > 300 || /\s/.test(s)) return null;
  if (!/^https?:\/\//.test(s)) s = `https://${s}`;
  let host: string;
  try {
    host = new URL(s).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  return host.length <= 100 && HOST.test(host) ? host : null;
}

/** Where many products live, each on a page of its own. */
const HOUSES =
  /^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|sourceforge\.net|npmjs\.com|pypi\.org|wordpress\.org|producthunt\.com|gumroad\.com|etsy\.com|medium\.com|sites\.google\.com|snapcraft\.io|flathub\.org|f-droid\.org|(?:[a-z-]+\.)?(?:facebook|instagram|linkedin|x|twitter|youtube|tiktok)\.com)$/;
/** Shops: their front door is nobody's own website either. */
const SHOPS =
  /^(apps\.apple\.com|itunes\.apple\.com|play\.google\.com|chromewebstore\.google\.com|chrome\.google\.com|apps\.microsoft\.com|microsoftedge\.microsoft\.com|addons\.mozilla\.org|marketplace\.visualstudio\.com|apps\.shopify\.com)$/;

/**
 * The website that only lends this rival a page, or null when the address is the rival's own.
 * github.com/TermiT/Flycut is Flycut, and github.com's 90,000 searches aren't Flycut's. github.com alone is
 * GitHub, a real rival of a place to keep code; hluk.github.io is CopyQ's own.
 */
export function lentBy(input: unknown): string | null {
  const host = competitorHost(input);
  if (!host) return null;
  if (SHOPS.test(host)) return host;
  const path = new URL(
    /^https?:\/\//i.test((input as string).trim()) ? (input as string).trim() : `https://${(input as string).trim()}`,
  ).pathname;
  return HOUSES.test(host) && path.replace(/\/+/g, '') ? host : null;
}

/** A rival's own website: somebody to race, to read and to compare with. */
export const ownHome = (input: unknown): string | null => (lentBy(input) ? null : competitorHost(input));

const nameFromHost = (host: string): string => {
  const first = host.split('.')[0] ?? host;
  return first.charAt(0).toUpperCase() + first.slice(1);
};

const isOwn = (host: string, site: Site): boolean => {
  const own = site.domain.replace(/^www\./, '').toLowerCase();
  return host === own || host.endsWith(`.${own}`) || own.endsWith(`.${host}`);
};

/** The competitors the last test found or was told about, with the address of each. */
function fromReport(report: Report | null): Competitor[] {
  const out: Competitor[] = [];
  const add = (name: string | undefined, url: string | undefined) => {
    const host = ownHome(url);
    // A name the test read off the web is somebody else's words: letters, digits and a few plain signs get
    // through.
    if (host && !out.some((c) => c.host === host))
      out.push({ name: sayable(name ?? '', 40) || nameFromHost(host), host });
  };
  for (const r of report?.context?.rivals ?? []) {
    if (typeof r === 'string') add(undefined, /\./.test(r) ? r : undefined);
    else add(r.name, r.url);
  }
  for (const r of report?.rivals?.rivals ?? []) if (r.reached) add(r.name, r.url);
  return out;
}

/**
 * The competitors somebody named, cleaned: real site addresses, never this site itself, no doubles, the first
 * five. `dropped` is what was left out, so the person who named them is told.
 */
export function cleanCompetitors(
  input: unknown,
  site: Site,
  report: Report | null = null,
): { list: Competitor[]; dropped: string[] } {
  const list: Competitor[] = [];
  const dropped: string[] = [];
  const known = fromReport(report);
  for (const raw of Array.isArray(input) ? input.slice(0, 20) : []) {
    const host = ownHome(raw);
    const said = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
    if (!host || isOwn(host, site)) {
      if (said) dropped.push(said);
      continue;
    }
    if (list.some((c) => c.host === host)) continue;
    if (list.length >= MOST_COMPETITORS) {
      dropped.push(said);
      continue;
    }
    list.push({ name: known.find((c) => c.host === host)?.name ?? nameFromHost(host), host });
  }
  return { list, dropped };
}

/** Whose pages to read: the ones somebody named, else the ones the last test found. */
export function competitorsFor(site: Site, report: Report | null, given: Competitor[]): Competitor[] {
  const list = given.length ? given : fromReport(report);
  return list.filter((c) => !isOwn(c.host, site)).slice(0, MOST_COMPETITORS);
}

/** Their robots.txt is asked first, and kept to: a file it closes to us is not opened. */
function polite(robots: Robots | null, fetcher: Fetcher): Fetcher {
  if (!robots) return fetcher;
  return async (url, o) => {
    try {
      const u = new URL(url);
      if (!allowed(robots, ROBOT_NAMES, `${u.pathname}${u.search}`))
        return {
          status: 0,
          url,
          headers: new Headers(),
          text: '',
          ms: 0,
          redirected: false,
          error: 'their robots.txt asks us not to',
        };
    } catch {}
    return fetcher(url, o);
  };
}

/**
 * Once the time for one competitor is up, nothing more of theirs is asked for: what was read so far is what
 * counts.
 */
function untilThen(until: number, fetcher: Fetcher): Fetcher {
  return async (url, o) => {
    const left = until - Date.now();
    if (left < 500)
      return { status: 0, url, headers: new Headers(), text: '', ms: 0, redirected: false, error: 'out of time' };
    return fetcher(url, { ...o, timeoutMs: Math.min(o?.timeoutMs ?? 10_000, left) });
  };
}

/**
 * One competitor's own list of pages, with a light touch: robots.txt and a few sitemap files, in a few
 * seconds.
 */
async function readOne(c: Competitor, open: Fetcher, eachMs: number): Promise<RivalSite> {
  const fetcher = untilThen(Date.now() + eachMs, open);
  const origin = `https://${c.host}`;
  const res = await fetcher(`${origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 300_000 });
  const robots = res.status === 200 && !/<html/i.test(res.text.slice(0, 500)) ? parseRobots(res.text) : null;
  // A site that sends everything to "www." (or away from it) names its sitemaps there: start where robots.txt
  // ended up.
  let home = origin;
  try {
    if (res.status === 200 && competitorHost(res.url) === c.host) home = new URL(res.url).origin;
  } catch {}
  const map = await readSitemaps(home, robots, polite(robots, fetcher), {
    files: 6,
    urls: 4000,
    bytes: 3_000_000,
    timeoutMs: 10_000,
  });
  return { name: c.name, host: c.host, found: map.found, urls: map.urls };
}

const within = <T>(work: Promise<T>, ms: number, late: T): Promise<T> =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(late), ms);
    (t as { unref?: () => void }).unref?.();
    work.then(
      (v) => (clearTimeout(t), resolve(v)),
      () => (clearTimeout(t), resolve(late)),
    );
  });

/**
 * Every competitor's list, all at once: they are different sites. Each gets a few seconds; a slow one keeps
 * what was read in that time, and one that fails counts as "no list we could read".
 */
export async function readCompetitors(list: Competitor[], fetcher: Fetcher, eachMs = 12_000): Promise<RivalSite[]> {
  const few = list.slice(0, MOST_COMPETITORS);
  return pool(few, few.length || 1, (c) =>
    within(readOne(c, fetcher, eachMs), eachMs + 3000, { name: c.name, host: c.host, found: false, urls: [] }),
  );
}

/** The same, and the lists as they were read, so what is new on each one can be compared with the read before. */
export async function readAndCompare(input: {
  competitors: Competitor[];
  yours: Array<{ page: string; title?: string; h1?: string }>;
  names: string[];
  fetcher: Fetcher;
  askBox?: boolean;
}): Promise<{ gaps: RivalGaps; sites: RivalSite[] }> {
  const sites = await readCompetitors(input.competitors, input.fetcher);
  const found = rivalGaps({ rivals: sites, yours: input.yours, names: input.names });
  if (input.askBox === false || !found.gaps.length) return { gaps: found, sites };
  const suggester = makeSuggester(input.fetcher, { delayMs: 60 });
  const gaps = await within(
    askSearchBox(found.gaps, (q) => suggester(q, 'google')),
    6000,
    found.gaps,
  );
  return { gaps: { ...found, gaps }, sites };
}
