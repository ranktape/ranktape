import type { KeptDomain } from '@ranktape/shared';
import { FIRST_COUNT, FIRST_PLACES, type FirstLinks } from '@ranktape/shared/src/first-links';
import type { Site } from '../db/app';
import { library, type EarnedLink } from '../grow/traffic';
import { onSharedHost } from '../proxy/proxy';
import { theBook, type Book } from './book';
import { mapName } from './open';
import { outwardOf } from './roads';
import { whoSent, type Came } from './watch';

let numbered: { book: Book; ids: Promise<Map<number, string>> } | null = null;
function idsOf(book: Book): Promise<Map<number, string>> {
  if (numbered?.book !== book) {
    const ids = Promise.all(FIRST_PLACES.map(async (p) => [await book.find(p.host), p.host] as const)).then(
      (all) => new Map(all.filter((x): x is readonly [number, string] => x[0] !== null)),
    );
    ids.catch((e) => {
      console.error('[first-links] the places could not be looked up', (e as Error).message);
      numbered = null;
    });
    numbered = { book, ids };
  }
  return numbered.ids;
}

function aheadOf(links: number): number {
  const below = FIRST_COUNT.linked.slice(0, Math.min(links, FIRST_COUNT.linked.length - 1)).reduce((a, n) => a + n, 0);
  return Math.floor((100 * below) / FIRST_COUNT.launches);
}

async function firstLinks(site: string, book: Book | null = theBook()): Promise<FirstLinks | null> {
  if (!book) return null;
  const host = mapName(site);
  const shared = onSharedHost(host);
  const [id, ids] = await Promise.all([shared ? null : book.find(host), idsOf(book)]);
  const own = id === null ? null : await book.links(id);
  const there = new Set(own?.kept.map((l) => ids.get(l.id)).filter((h) => h !== undefined));
  const giant = own && own.count > own.kept.length;
  const out = giant ? outwardOf(book) : null;
  if (out) {
    const left = [...ids].filter(([, h]) => !there.has(h));
    for (let i = 0; i < left.length; i += 6)
      await Promise.all(
        left.slice(i, i + 6).map(async ([from, h]) => (await out.links(from)).ids.includes(id!) && there.add(h)),
      );
  }
  return {
    host,
    links: own?.count ?? 0,
    ahead: aheadOf(own?.count ?? 0),
    ...(shared ? { shared: true as const } : {}),
    ...(giant && !out ? { partly: true as const } : {}),
    places: FIRST_PLACES.map((p) => ({ ...p, ...(there.has(p.host) ? { there: 'map' as const } : {}) })),
  };
}

export async function firstFor(
  site: Site,
  book: Book | null = theBook(),
  sentBy: (site: Site) => Promise<Came[] | null> = whoSent,
): Promise<FirstLinks | null> {
  const made = site.domain.endsWith('.local')
    ? await library.read<FirstLinks | null>(site.id, 'first', null)
    : await firstLinks(site.domain, book);
  if (!made) return null;
  const [domain, yours, came, states] = await Promise.all([
    library.read<KeptDomain | null>(site.id, 'domain', null),
    library.read<EarnedLink[]>(site.id, 'links', []),
    sentBy(site),
    library.read<Record<string, { state: 'done' | 'skip' | 'ai' }>>(site.id, 'states', {}),
  ]);
  const seen = new Set([
    ...(domain?.found ?? []).filter((f) => f.state === 'there').map((f) => f.host),
    ...yours.filter((l) => l.live).map((l) => mapName(new URL(l.url).hostname)),
  ]);
  const people = new Map<string, number>();
  for (const c of came ?? []) people.set(mapName(c.host), (people.get(mapName(c.host)) ?? 0) + c.people);
  return {
    ...made,
    places: made.places.map((p) => {
      const name = mapName(p.host);
      const sent = people.get(name);
      const there = p.there ?? (seen.has(name) ? 'seen' : sent ? 'came' : undefined);
      const state = states[`map:${p.host}`]?.state;
      return { ...p, ...(there ? { there } : {}), ...(sent ? { people: sent } : {}), ...(state ? { state } : {}) };
    }),
  };
}
