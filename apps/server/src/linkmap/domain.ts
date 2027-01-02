import type { Giver } from '@ranktape/shared';
import { hidesLinks } from './answer';
import { DAMPING, type Book, type Link } from './book';
import { mapName } from './open';
import { chance, type Place } from './read';

/**
 * How strong a domain is, who makes it so, and what one more link would do. Everything here is worked out
 * from the book (book.ts); nothing is guessed. Where the map can't know something (a site it hasn't met, a
 * link younger than the map), the answer says so.
 */

export interface Facts {
  host: string;
  /** its place among all websites; null when the map hasn't met it, or nobody links to it */
  place: number | null;
  /** 0 to 100, on the way from the last place to the first */
  strength: number | null;
  /** websites that link to it */
  links: number;
  /** websites it links to; null when the map hasn't met it */
  gives: number | null;
  /** its score, in the map's own small numbers */
  score: number;
}

export interface Made {
  facts: Facts;
  /** the ones that give most, first */
  from: Giver[];
  /** what all the others give together, in percent, and how many they are */
  rest: { part: number; many: number };
}

const none = (host: string, book: Book): Facts => ({
  host,
  place: null,
  strength: null,
  links: 0,
  gives: null,
  score: book.meta.base,
});

/** One website's facts, and its links for whoever needs them next. */
export async function read(book: Book, host: string): Promise<{ facts: Facts; id: number | null; kept: Link[] }> {
  const id = await book.find(mapName(host));
  if (id === null) return { facts: none(host, book), id, kept: [] };
  const [place, gives, { count, kept }] = await Promise.all([book.places([id]), book.gives([id]), book.links(id)]);
  // Without a link everybody is in the same place, and the map puts 80 million of them in some order. That
  // order means nothing.
  const at = count ? place.get(id)! : null;
  return {
    facts: {
      host,
      place: at,
      strength: at === null ? null : book.scale.strengthOf(at),
      links: count,
      gives: gives.get(id)!,
      score: at === null ? book.meta.base : book.scale.scoreAt(at),
    },
    id,
    kept,
  };
}

/**
 * How strong many websites are, read together. Null: the map hasn't met it, or its place means nothing
 * without a link.
 */
export async function strengthsOf(book: Book, hosts: string[]): Promise<Map<string, number | null>> {
  const all = [...new Set(hosts)];
  const facts = await Promise.all(all.map((h) => factsOf(book, h)));
  return new Map(all.map((h, i) => [h, facts[i]!.strength]));
}

export const factsOf = async (book: Book, host: string): Promise<Facts> => (await read(book, host)).facts;

/** What all its links bring together, so the parts of a small domain add up to a hundred too. */
export const brought = (book: Book, facts: Facts, kept: Link[]): number =>
  Math.max(
    kept.reduce((a, l) => a + l.share, 0),
    (facts.score - book.meta.base) / DAMPING,
  ) || 1;

/** Who makes a domain strong: its links by what each adds. */
export async function madeOf(book: Book, host: string, top = 12): Promise<Made> {
  const { facts, kept } = await read(book, host);
  const first = kept.slice(0, top);
  const ids = first.map((l) => l.id);
  const [names, places, gives] = await Promise.all([book.names(ids), book.places(ids), book.gives(ids)]);
  const total = brought(book, facts, kept);
  const part = (share: number) => Math.round((1000 * share) / total) / 10;
  const from = first.map((l) => ({
    host: names.get(l.id)!,
    place: places.get(l.id)!,
    gives: gives.get(l.id)!,
    part: part(l.share),
  }));
  const many = facts.links - from.length;
  return {
    facts,
    from,
    rest: { part: many ? Math.max(0, Math.round(10 * (100 - from.reduce((a, g) => a + g.part, 0))) / 10) : 0, many },
  };
}

/** What a website gives to each it links to, once you are one more of them. */
export const shareOf = (book: Book, place: number, gives: number): number => book.scale.scoreAt(place) / (gives + 1);

/**
 * What a new link from each of these would add to a score. A website the map hasn't met adds nothing we could
 * count, and nor does one that hides its links from the map (answer.ts, hidesLinks): the next map wouldn't
 * see this one either.
 */
export async function shares(
  book: Book,
  hosts: string[],
): Promise<Map<string, { share: number; place: number; gives: number; quiet: boolean }>> {
  const ids = new Map<string, number>();
  for (const h of new Set(hosts)) {
    const id = await book.find(mapName(h));
    if (id !== null) ids.set(h, id);
  }
  const list = [...ids.values()];
  const [places, gives, links] = await Promise.all([
    book.places(list),
    book.gives(list),
    Promise.all(list.map(async (id) => [id, (await book.links(id)).count] as const)),
  ]);
  const linked = new Map(links);
  return new Map(
    [...ids].map(([h, id]) => {
      const place = places.get(id)!;
      const g = gives.get(id)!;
      const quiet = hidesLinks(mapName(h), linked.get(id)!, g);
      return [h, { share: quiet ? 0 : shareOf(book, place, g), place, gives: g, quiet }];
    }),
  );
}

/**
 * Places in the order worth asking: how likely one like it is to link to a product like this (read.ts,
 * chance), times how far up its link would take it, counted in tenfolds, because from the ten millionth place
 * to the millionth is as far as from the millionth to the hundred thousandth. Only by what a link adds,
 * giants nobody gets into stood first; only by how likely, lists that link to everybody and add nothing.
 */
export function bestFirst<P extends Place>(
  book: Book,
  places: P[],
  links: Record<string, number | null>,
  has: { score: number; links: number },
): P[] {
  const was = book.scale.placeAt(has.score);
  const rate = new Map(
    places.map((p) => {
      const likely = chance(
        p,
        p.rivals.map((h) => links[h] ?? 1),
        has.links,
      );
      return [
        p,
        { likely, worth: likely * Math.log10(was / after(book, has.score, [shareOf(book, p.rank, p.gives)]).place) },
      ];
    }),
  );
  return [...places].sort(
    (a, b) => rate.get(b)!.worth - rate.get(a)!.worth || rate.get(b)!.likely - rate.get(a)!.likely,
  );
}

/** Names everybody knows, so a place says something to somebody who has never seen one. */
const KNOWN_NAMES = ['wikipedia.org', 'producthunt.com', 'indiehackers.com'];
let namesOn: { map: string; known: Array<{ host: string; place: number }> } | null = null;
export async function knownNames(book: Book): Promise<Array<{ host: string; place: number }>> {
  if (namesOn?.map !== book.meta.map) {
    const known = await Promise.all(
      KNOWN_NAMES.map(async (host) => ({ host, place: (await factsOf(book, host)).place })),
    );
    namesOn = {
      map: book.meta.map,
      known: known.filter((k): k is { host: string; place: number } => k.place !== null),
    };
  }
  return namesOn.known;
}

/** Where a score stands once these shares are added to it. */
export function after(book: Book, score: number, more: number[]): { place: number; strength: number } {
  const place = book.scale.placeAt(score + DAMPING * more.reduce((a, s) => a + s, 0));
  return { place, strength: book.scale.strengthOf(place) };
}

/**
 * How far a place moves from one map to the next when nobody does anything: the web is read anew every time.
 * Half of all websites are between `low` and `high`, nine in ten between `least` and `most`.
 */
const DRIFT: Array<{ upTo: number; least: number; low: number; high: number; most: number }> = [
  { upTo: 1_000, least: -0.9, low: -0.5, high: -0.2, most: 0.5 },
  { upTo: 10_000, least: -4.1, low: -1.2, high: 0, most: 0.9 },
  { upTo: 100_000, least: -5.4, low: -1.1, high: -0.3, most: 0.8 },
  { upTo: 300_000, least: -4.5, low: -1.3, high: -0.3, most: 0.9 },
  { upTo: 1_000_000, least: -14.6, low: -1.8, high: -0.3, most: 1.6 },
  { upTo: 2_000_000, least: -13.7, low: -1.5, high: -0.2, most: 1.5 },
  { upTo: 5_000_000, least: -7.2, low: -1.6, high: -0.3, most: 1.4 },
  { upTo: 10_000_000, least: -7.7, low: -1.5, high: -0.4, most: 1.6 },
  { upTo: 20_000_000, least: -5.1, low: -1.5, high: -0.3, most: 1.3 },
  { upTo: 40_000_000, least: -3.9, low: -1.2, high: -0.4, most: 1.5 },
  { upTo: Infinity, least: -2, low: -0.8, high: -0.3, most: 0.3 },
];

/**
 * How many websites link to one that stands there: half of them have at least this many. It says what is
 * usual at a place, not what it takes: one good link can do what forty do.
 */
export const USUAL: Array<{ upTo: number; links: number }> = [
  { upTo: 1_000, links: 106_661 },
  { upTo: 10_000, links: 5_432 },
  { upTo: 30_000, links: 1_105 },
  { upTo: 100_000, links: 771 },
  { upTo: 300_000, links: 271 },
  { upTo: 1_000_000, links: 51 },
  { upTo: 2_000_000, links: 32 },
  { upTo: 5_000_000, links: 22 },
  { upTo: 10_000_000, links: 9 },
  { upTo: 20_000_000, links: 5 },
  { upTo: 40_000_000, links: 2 },
  { upTo: 100_000_000, links: 1 },
];
export const usualLinks = (place: number): number | null => USUAL.find((u) => place <= u.upTo)?.links ?? null;

/**
 * Did it move by itself, or did something happen? Judged against the other websites that stood at the same
 * place.
 */
export function moved(
  before: { place: number; strength: number },
  now: { strength: number },
): 'up' | 'down' | 'as others' {
  const d = DRIFT.find((x) => before.place <= x.upTo)!;
  const by = now.strength - before.strength;
  return by > d.most ? 'up' : by < d.least ? 'down' : 'as others';
}
