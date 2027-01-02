import type { Site } from '../db/app';
import { onSharedHost } from '../proxy/proxy';
import { theBook, type Book } from './book';
import { factsOf } from './domain';
import { mapName } from './open';
import { domainKept } from './watch';

/** How big some websites are beside this one: each one's place among all of them, by the host it was asked by. */
export interface Beside {
  /** websites on the map */
  of: number;
  /** the site's own place, the same one its Domain screen shows; null when nobody links to it */
  you: number | null;
  /** null: the map hasn't met it, nobody links to it, or it is a free address whose links count for its host */
  place: Map<string, number | null>;
}

const TOGETHER = 8;

/** null: this server has no map of the web. */
export async function beside(site: Site, hosts: string[], book: Book | null = theBook()): Promise<Beside | null> {
  if (!book) return null;
  const placeOf = async (host: string) => (onSharedHost(mapName(host)) ? null : (await factsOf(book, host)).place);
  const all = [...new Set(hosts)];
  const place = new Map<string, number | null>();
  for (let i = 0; i < all.length; i += TOGETHER) {
    const some = all.slice(i, i + TOGETHER);
    const got = await Promise.all(some.map(placeOf));
    some.forEach((h, k) => place.set(h, got[k]!));
  }
  const kept = await domainKept(site.id);
  return {
    of: book.meta.sites,
    you: kept && kept.host === mapName(site.domain) ? kept.now.place : await placeOf(site.domain),
    place,
  };
}
