import { mapMonths, type AnyDomain, type FoundLink, type OneLink, type PlaceSeen } from '@ranktape/shared/src/domain';
import { onSharedHost, rootDomain } from '../proxy/proxy';
import { theBook, type Book } from './book';
import { after, brought, factsOf, knownNames, madeOf, read, shares, usualLinks } from './domain';
import { mapName } from './open';

/**
 * Any website's place, for anybody who asks and without an account: how strong it is among all of them, who
 * makes it so, and what a link from one more would do. The owner's own screen (watch.ts) uses the same book
 * and the same arithmetic, so the two never say different numbers. Nothing is kept about who asked, or for
 * what.
 */

const GIVERS = 12;
/** A name nobody wants to find on their screen. Its link is counted with the others, without its name. */
export const RUDE = /porn|xxx|hentai|milf|escort|nude|fuck|camgirl|sexcam|xvideo|onlyfans/i;

/**
 * What a link from `from` does to `to`, or would. `found`: links to it that are younger than the map
 * (watch.ts).
 */
export async function oneLink(book: Book, to: string, from: string, found: FoundLink[] = []): Promise<OneLink> {
  const host = mapName(from);
  const [own, theirs] = await Promise.all([read(book, to), shares(book, [host])]);
  const there = found.filter((f) => f.state === 'there');
  const young = there.map((f) => f.share);
  const s = theirs.get(host);
  const at = { host, place: s?.place ?? null, gives: s?.gives ?? null };
  const id = await book.find(host);
  const link = own.kept.find((l) => l.id === id) ?? there.find((f) => f.host === host);
  if (link) {
    const all = brought(book, own.facts, own.kept) + young.reduce((a, x) => a + x, 0);
    const others = own.facts.links + there.length - 1;
    return {
      ...at,
      is: 'there',
      part: Math.round((1000 * link.share) / all) / 10,
      ...(others && link.share ? { then: after(book, own.facts.score, [...young, -link.share]) } : {}),
    };
  }
  if (!s) return { ...at, is: 'unknown' };
  if (s.quiet) return { ...at, is: 'hides' };
  return { ...at, is: 'new', then: after(book, own.facts.score, [...young, s.share]) };
}

export async function anyDomain(
  site: string,
  from?: string | null,
  book: Book | null = theBook(),
): Promise<AnyDomain | null> {
  if (!book) return null;
  const host = mapName(site);
  const [{ facts, from: givers, rest }, link] = await Promise.all([
    madeOf(book, host, GIVERS),
    from && mapName(from) !== host ? oneLink(book, host, from) : undefined,
  ]);
  const rude = givers.filter((g) => RUDE.test(g.host));
  return {
    host,
    place: facts.place,
    strength: facts.strength,
    links: facts.links,
    gives: facts.gives,
    of: book.meta.sites,
    map: mapMonths(book.meta.map),
    from: givers.filter((g) => !rude.includes(g)),
    rest: {
      many: rest.many + rude.length,
      part: Math.round(10 * (rest.part + rude.reduce((a, g) => a + g.part, 0))) / 10,
    },
    usual: facts.place === null ? null : usualLinks(facts.place),
    ...(onSharedHost(host) ? { on: rootDomain(host) } : {}),
    ...(link ? { link } : {}),
  };
}

/** Where most people who build with AI already have a page of their own to put their address on. */
const FIRST_LINK = 'github.com';
const NAMES: Record<string, string> = {
  'wikipedia.org': 'Wikipedia',
  'producthunt.com': 'Product Hunt',
  'indiehackers.com': 'Indie Hackers',
};

/**
 * The first thing a new owner is told, in the moment they type their address: nothing has to be opened for
 * it. Null where the map can't say anything: no map here, or a free address, whose links count for its host.
 */
export async function placeSeen(
  domain: string,
  rivals: Array<{ host: string; name: string }> = [],
  book: Book | null = theBook(),
): Promise<PlaceSeen | null> {
  const host = mapName(domain);
  if (!book || host.endsWith('.local') || onSharedHost(host)) return null;
  const [d, known, ...stand] = await Promise.all([
    anyDomain(host, null, book),
    knownNames(book),
    ...rivals
      .filter((r) => mapName(r.host) !== host && !onSharedHost(mapName(r.host)))
      .slice(0, 4)
      .map(async (r) => ({ ...r, place: (await factsOf(book, r.host)).place })),
  ]);
  const others = stand.filter((r): r is typeof r & { place: number } => r.place !== null);
  const first = d!.place === null ? (await anyDomain(host, FIRST_LINK, book))!.link : null;
  return {
    place: d!.place,
    of: d!.of,
    links: d!.links,
    from: d!.from.slice(0, 3).map((f) => f.host),
    ...(first?.then ? { first: { host: first.host, place: first.then.place } } : {}),
    others: others.length ? others : known.map((k) => ({ ...k, name: NAMES[k.host] ?? k.host })),
  };
}
