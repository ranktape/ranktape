import type { Site } from '../db/app';
import { onSharedHost } from '../proxy/proxy';
import { theBook, type Book } from './book';
import { factsOf } from './domain';
import { mapName } from './open';
import { domainKept } from './watch';

export interface Beside {
  of: number;
  you: number | null;
  place: Map<string, number | null>;
}

const TOGETHER = 8;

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
