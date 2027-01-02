/**
 * A domain's place among all websites, who makes it strong, and which link would move it: what the server
 * works out (apps/server/src/linkmap/watch.ts) and the Domain screen draws.
 */

export interface Standing {
  /** its place among all websites; null when the map hasn't met it, or nobody links to it */
  place: number | null;
  /**
   * 0 to 100, on the way from the last place to the first: each ten times fewer websites ahead is about 12
   * points
   */
  strength: number | null;
  /** websites that link to it */
  links: number;
}

export interface Giver {
  host: string;
  place: number;
  /** how many websites it links to: the fewer, the more each gets */
  gives: number;
  /** the part of this domain's strength that comes from it, in percent */
  part: number;
  /** a link younger than the map: when we first knew */
  since?: number;
}

/** The ones that give most, first, and what all the others give together. */
export interface Makers {
  from: Giver[];
  rest: { part: number; many: number };
}

export interface FoundLink {
  /** as the map would call it */
  host: string;
  /** the page with the link, when we know it */
  url: string | null;
  how: 'visit' | 'post' | 'yours';
  /**
   * there: we opened the page and saw it. came: somebody came from it, and we couldn't see where. gone: it
   * was there.
   */
  state: 'there' | 'came' | 'gone';
  /** when we first knew, and when we last looked */
  at: number;
  looked: number | null;
  /** its place on the map; null when the map hasn't met it */
  place: number | null;
  /** what it adds; 0 when that can't be known */
  share: number;
  /**
   * a website that hides its links from the map (Medium, Reddit): the link is good for people, and no map
   * will see it
   */
  quiet?: boolean;
}

/** A website that links to a rival and not here, and where this one would stand with a link from it. */
export interface NextLink {
  host: string;
  name?: string;
  line?: string;
  /** the very page that names the rivals, when the night crew has read it */
  page?: { url: string; title: string };
  place: number;
  rivals: string[];
  then: { place: number; strength: number };
}

export interface KeptDomain {
  v: 1;
  at: number;
  host: string;
  map: string;
  /** websites on the map */
  of: number;
  /** as the map has it, and who gives it its strength there */
  base: Standing & { score: number } & Makers;
  /** with the links that came after the map */
  now: Standing & Makers;
  found: FoundLink[];
  /** the maps before this one, newest first */
  past: Array<Standing & { map: string; at: number }>;
  /**
   * every place it has stood at and since when, oldest first, from the day it was first worked out: what "a
   * week ago" is read from
   */
  places?: Array<{ at: number; place: number | null }>;
  /** what the newest map changed, judged against websites that stood where this one did */
  move: 'up' | 'down' | 'as others' | null;
  rivals: Array<Standing & { host: string; name: string }>;
  /** what to get next, as it was when this was worked out (it is worked out again for whoever looks) */
  next: NextLink[];
  /** people and money each linking website sent in 28 days, by its name on the map */
  sent: Record<string, { people: number; money: number }>;
  /** where it would stand with the first few of `next` together */
  together?: { place: number; strength: number; many: number } | null;
  /** a few names everybody knows, for scale */
  known?: Array<{ host: string; place: number }>;
  /** the product in one breath, for the words an owner can start from */
  pitch?: string;
}

/** `N`: a place to get next, with the job made of it (the screen's own shape, from the engine). */
export interface DomainView<N extends NextLink = NextLink> {
  /**
   * off: this server has no map of the web. none: an address no map can know. working: it takes a few
   * seconds.
   */
  state: 'off' | 'none' | 'working' | 'ready';
  domain: KeptDomain | null;
  /** its place a week ago; null when there was none, or it can't be worked out */
  week: number | null;
  next: N[];
  together: { place: number; strength: number; many: number } | null;
  /** nobody is named as a rival yet, so there is nobody whose links could be looked through */
  noRivals: boolean;
  /** the rivals' links are being looked through right now: a few seconds */
  looking: boolean;
}

/** How many of what to get next are shown first, and counted together. */
export const NEXT_FIRST = 6;

const MONTHS: Record<string, string> = {
  jan: 'January',
  feb: 'February',
  mar: 'March',
  apr: 'April',
  may: 'May',
  jun: 'June',
  jul: 'July',
  aug: 'August',
  sep: 'September',
  oct: 'October',
  nov: 'November',
  dec: 'December',
};

export function mapMonths(id: string): string {
  const year = /\d{4}/.exec(id)?.[0] ?? '';
  const months = id
    .split('-')
    .map((p) => MONTHS[p])
    .filter(Boolean);
  if (!months.length) return year;
  return `${months[0]}${months.length > 1 ? ` to ${months.at(-1)}` : ''} ${year}`.trim();
}

/** Any website, for anybody who asks (server linkmap/any.ts): the command line, an AI. */
export interface AnyDomain extends Standing {
  host: string;
  /** websites on the map */
  of: number;
  map: string;
  /**
   * a free address its host gave out (mine.vercel.app): the map knows only the host, and has no place for
   * this one
   */
  on?: string;
  /** websites it links to; null when the map hasn't met it */
  gives: number | null;
  /** who gives it most of its strength, and what all the others give together */
  from: Array<Omit<Giver, 'since'>>;
  rest: { part: number; many: number };
  /** half of the websites that stand about there have at least this many linking to them */
  usual: number | null;
  /** what a link from one more website would do, when one was asked about */
  link?: OneLink;
}

/**
 * What the first minute says about a domain, before the website itself has been opened (server
 * grow/first.ts).
 */
export interface PlaceSeen {
  place: number | null;
  of: number;
  links: number;
  /** who gives most of its strength: three at most */
  from: string[];
  /** no place yet: where one link from there would bring it */
  first?: { host: string; place: number };
  /** the rivals the test found, or names everybody knows while there are none */
  others: Array<{ host: string; name: string; place: number }>;
}

export interface OneLink {
  host: string;
  /**
   * new: it doesn't link here yet, and `then` is where its link would bring it. there: it does already, for
   * `part` percent of the strength, and `then` is where it would stand without. hides: the map can't see its
   * links (Medium, Reddit). unknown: the map hasn't met it.
   */
  is: 'new' | 'there' | 'hides' | 'unknown';
  place: number | null;
  /** how many it links to: each gets one part of that many */
  gives: number | null;
  part?: number;
  then?: { place: number; strength: number };
}
