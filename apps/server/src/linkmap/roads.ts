import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapMonths } from '@ranktape/shared/src/domain';
import type { Closer, Nearer, OwnRoad, Proof, Road, Stop } from '@ranktape/shared/src/road';
import { SHARED_HOSTS } from '../proxy/proxy';
import { isQuiet } from './answer';
import { RUDE } from './any';
import { theBook, type Book } from './book';
import { mapName } from './open';
import { hasOutward, Outward } from './outward';
import { chance } from './read';
import { findRoad, holds } from './road';

/** How far is Hacker News from my website, and who would bring it closer? */

/** Files, fonts and pictures of other people lie there: "a link from it" is nobody's word. */
const MACHINES = new Set(
  `googleapis.com gstatic.com googleusercontent.com googletagmanager.com google-analytics.com amazonaws.com cloudfront.net azureedge.net windows.net akamaihd.net
  fastly.net cloudflare.com cdninstagram.com fbcdn.net twimg.com ytimg.com gravatar.com wp.com jsdelivr.net unpkg.com bootstrapcdn.com fontawesome.com
  jquery.com typekit.net shopifycdn.com squarespace-cdn.com wixstatic.com parastorage.com hubspotusercontent.com list-manage.com sentry.io doubleclick.net
  schema.org w3.org gmpg.org ogp.me aliyuncs.com myhuaweicloud.com myqcloud.com bcebos.com alicdn.com digitaloceanspaces.com backblazeb2.com yimg.com sinaimg.cn
  bit.ly t.co goo.gl tinyurl.com ow.ly buff.ly lnkd.in youtu.be amzn.to wa.me t.me g.page linktr.ee sharethis.com addtoany.com addthis.com spacerrapps.com`.split(
    /\s+/,
  ),
);
/** a.github.io and b.github.io are two people. */
const SHARED = new Set([
  ...SHARED_HOSTS,
  ...readFileSync(join(import.meta.dir, 'shared-hosts.txt'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#')),
]);

let opened: { dir: string; out: Outward } | null = null;
export function outwardOf(book: Book): Outward | null {
  if (opened?.dir === book.dir) return opened.out;
  if (!hasOutward(book.dir)) return null;
  const old = opened?.out;
  opened = { dir: book.dir, out: new Outward(book.dir) };
  if (old)
    setTimeout(
      () => void old.close().catch((e) => console.error('[roads] closing the old half', (e as Error).message)),
      60_000,
    );
  return opened.out;
}

/** Where the last few starts lead. Most people ask from the same four. */
const leads = new Map<number, Uint32Array>();
const HELD = 24 * 1024 * 1024;
async function leadsOf(out: Outward, id: number): Promise<Uint32Array> {
  const had = leads.get(id);
  if (had) {
    leads.delete(id);
    leads.set(id, had);
    return had;
  }
  const { ids } = await out.links(id);
  leads.set(id, ids);
  let held = [...leads.values()].reduce((a, l) => a + l.byteLength, 0);
  for (const [k, l] of leads) {
    if (held <= HELD || k === id) break;
    leads.delete(k);
    held -= l.byteLength;
  }
  return ids;
}

/**
 * Not on a road: machines, hosts whose pages belong to thousands of strangers, lists that link to everybody
 * and that nobody links to, and names nobody wants on their screen.
 */
async function strangers(book: Book, ids: number[]): Promise<Set<number>> {
  const [names, places, gives] = await Promise.all([book.names(ids), book.places(ids), book.gives(ids)]);
  return new Set(
    ids.filter((id) => {
      const [host, place, g] = [names.get(id)!, places.get(id)!, gives.get(id)!];
      return (
        MACHINES.has(host) ||
        SHARED.has(host) ||
        RUDE.test(host) ||
        /(?:^|[.-])(?:xn--|casino|bet|slot|viagra|seo-?links?|backlinks?)/i.test(host) ||
        (g > 3000 && place > 300_000) ||
        (g > 300 && place > 5_000_000)
      );
    }),
  );
}

/**
 * Of those who link to the end and whom the start links to, the one worth showing: somebody with a website of
 * their own who picks what they link to. Google, GoDaddy and GitHub link to half the web; a road through them
 * is true and says little, so they stand on it only when nobody else does. They come strongest first.
 */
export async function telling(book: Pick<Book, 'places' | 'gives'>, ids: number[]): Promise<number> {
  const [places, gives] = await Promise.all([book.places(ids), book.gives(ids)]);
  return (
    ids.find((id) => places.get(id)! > 150 && gives.get(id)! <= 3000) ??
    ids.find((id) => gives.get(id)! <= 30_000) ??
    ids[0]!
  );
}

async function stopsOf(book: Book, ids: number[]): Promise<Stop[]> {
  const [names, places, gives, links] = await Promise.all([
    book.names(ids),
    book.places(ids),
    book.gives(ids),
    Promise.all(ids.map(async (id) => (await book.links(id)).count)),
  ]);
  return ids.map((id, i) => ({
    host: names.get(id)!,
    place: links[i] ? places.get(id)! : null,
    gives: gives.get(id)!,
  }));
}

type Prove = (from: string, to: string) => Promise<Proof | null>;
/**
 * The road with the page behind its first step. Asked of somebody else's website, so never while others wait
 * for our disk.
 */
export async function proven(road: Road, prove?: Prove): Promise<Road> {
  const proof = prove && road.stops && road.stops.length > 1 ? await prove(road.from, road.stops[1]!.host) : null;
  return proof ? { ...road, proof } : road;
}

export async function roadBetween(
  fromHost: string,
  toHost: string,
  o: { book?: Book | null } = {},
): Promise<Road | null> {
  const book = o.book === undefined ? theBook() : o.book;
  const out = book && outwardOf(book);
  if (!book || !out) return null;
  const [from, to] = [mapName(fromHost), mapName(toHost)];
  const base = { from, to, stops: null, sure: true, ways: 0, of: book.meta.sites, map: mapMonths(book.meta.map) };
  const [a, b] = await Promise.all([book.find(from), book.find(to)]);
  if (a === null) return { ...base, none: 'from' };
  if (b === null) return { ...base, none: 'to' };
  if (a !== b && !(await book.links(b)).count) return { ...base, none: 'nobody' };
  const found = await findRoad(book, await leadsOf(out, a), a, b, {
    skip: (ids) => strangers(book, ids),
    last: (ids) => telling(book, ids),
  });
  if (!found.road) return { ...base, sure: found.sure, none: found.lists ? 'lists' : 'far' };
  return { ...base, stops: await stopsOf(book, found.road), sure: found.sure, ways: found.ways };
}

const SHOWN = 12;
const MOST_GIVEN = 20_000;
/** The first 1,500 of 126 million. */
const GIANTS = 84_000;
/**
 * Who stands beside a website: those that the same people link to. Read from where its own best links lead,
 * so it needs no name from anybody; a site with a handful of links from lists has no neighbours worth the
 * word, and gets none.
 */
async function besideOf(book: Book, out: Outward, id: number, most = 4): Promise<string[]> {
  const { kept } = await book.links(id);
  const best = kept.slice(0, 40);
  const gives = await book.gives(best.map((l) => l.id));
  const near = new Map<number, { n: number; w: number }>();
  let read = 0;
  await Promise.all(
    best.map(async (l) => {
      // A list of thousands says nothing about who is like whom.
      if (gives.get(l.id)! > 1500) return;
      read++;
      for (const t of (await out.links(l.id, 1500)).ids) {
        if (t === id) continue;
        const had = near.get(t) ?? near.set(t, { n: 0, w: 0 }).get(t)!;
        had.n++;
        had.w += 1 / Math.log(2 + gives.get(l.id)!);
      }
    }),
  );
  if (read < 4) return [];
  const often = [...near]
    .filter(([, v]) => v.n >= 3)
    .sort((a, b) => b[1].w - a[1].w)
    .slice(0, 300);
  const ids = often.map(([k]) => k);
  if (!ids.length) return [];
  const [places, bad] = [await book.places(ids), await strangers(book, ids)];
  // Everybody links to the giants. What counts is being linked beside you more often than their size
  // explains.
  const list = often
    .filter(([k]) => !bad.has(k) && places.get(k)! > 3000)
    .sort((a, b) => b[1].w * Math.log10(places.get(b[0])!) - a[1].w * Math.log10(places.get(a[0])!));
  const names = await book.names(list.slice(0, most).map(([k]) => k));
  return list.slice(0, most).map(([k]) => names.get(k)!);
}

/**
 * Websites the start links to, that link to others like you and not to you: one link from any of them and it
 * is two steps.
 */
export async function closer(
  fromHost: string,
  toHost: string,
  named: string[],
  given: Book | null = theBook(),
): Promise<Closer | null> {
  const book = given;
  const out = book && outwardOf(book);
  if (!book || !out) return null;
  const [from, to] = [mapName(fromHost), mapName(toHost)];
  const [a, b] = await Promise.all([book.find(from), book.find(to)]);
  const empty: Closer = { from, to, then: 2, places: [], many: 0, beside: [] };
  if (a === null) return empty;
  const like = named.length
    ? [...new Set(named.map(mapName))].filter((h) => h !== to).slice(0, 4)
    : b === null
      ? []
      : await besideOf(book, out, b);
  const known = (await Promise.all(like.map(async (host) => ({ host, id: await book.find(host) })))).filter(
    (x): x is { host: string; id: number } => x.id !== null,
  );
  if (!known.length) return empty;
  const start = await leadsOf(out, a);
  const own = b === null ? { count: 0, kept: [] } : await book.links(b);
  const already = new Set([a, ...(b === null ? [] : [b]), ...known.map((k) => k.id), ...own.kept.map((l) => l.id)]);
  const met = new Map<number, string[]>();
  const gets = new Map<string, number>();
  for (const { host, id } of known) {
    const { count, kept } = await book.links(id);
    gets.set(host, count);
    for (const l of kept)
      if (!already.has(l.id) && holds(start, l.id)) (met.get(l.id) ?? met.set(l.id, []).get(l.id)!).push(host);
  }
  const ids = [...met.keys()];
  const [places, gives] = await Promise.all([book.places(ids), book.gives(ids)]);
  const list = ids
    .map((id) => ({ id, place: places.get(id)!, gives: gives.get(id)!, beside: met.get(id)! }))
    // A giant answers nobody's mail, and who links to twenty thousand websites is a list or a farm of made-up
    // numbers.
    .filter((p) => p.gives <= MOST_GIVEN && p.place >= book.meta.sites / GIANTS && p.place <= 5_000_000)
    .map((p) => ({
      ...p,
      likely: chance(
        { rank: p.place, gives: p.gives },
        p.beside.map((h) => gets.get(h)!),
        own.count,
      ),
    }))
    .sort((x, y) => y.likely - x.likely || x.place - y.place);
  const places2: Nearer[] = [];
  let many = 0;
  for (let i = 0; i < Math.min(list.length, 240); i += 60) {
    const some = list.slice(i, i + 60);
    const bad = await strangers(
      book,
      some.map((p) => p.id),
    );
    const names = await book.names(some.map((p) => p.id));
    for (const p of some) {
      if (bad.has(p.id)) continue;
      // Medium and Reddit give next to nothing of what they get: nobody is sent there for a link.
      if (places2.length < SHOWN && p.place <= 300_000 && isQuiet((await book.links(p.id)).count, p.gives)) continue;
      many++;
      if (places2.length < SHOWN)
        places2.push({
          host: names.get(p.id)!,
          place: p.place,
          gives: p.gives,
          beside: p.beside,
          oneIn: Math.max(2, Math.round(1 / p.likely)),
        });
    }
  }
  return {
    from,
    to,
    then: 2,
    places: places2,
    many: many + Math.max(0, list.length - 240),
    beside: known.map((k) => k.host),
  };
}

/**
 * The owner's road from Hacker News. `young` link to them since the map was made (watch.ts found them), so
 * the road can be shorter than the map knows; `next` are the links they could get, and which of those would
 * make it two steps.
 */
export async function ownRoad(
  own: string,
  young: string[],
  next: string[],
  o: { book?: Book | null; prove?: Prove } = {},
): Promise<OwnRoad | null> {
  const book = o.book === undefined ? theBook() : o.book;
  const out = book && outwardOf(book);
  if (!book || !out) return null;
  const from = 'ycombinator.com';
  const [road, a] = [await roadBetween(from, own, { book }), await book.find(from)];
  if (!road || a === null) return null;
  const start = await leadsOf(out, a);
  const led = async (hosts: string[]) => {
    const ids = await Promise.all(hosts.map((h) => book.find(mapName(h))));
    const bad = await strangers(
      book,
      ids.filter((id) => id !== null),
    );
    return ids.map((id) => (id !== null && !bad.has(id) && holds(start, id) ? id : null));
  };
  const [met, could] = [await led(young), await led(next)];
  const near = next.filter((_, i) => could[i] !== null);
  const i = met.findIndex((id) => id !== null);
  if (i < 0 || (road.stops && road.stops.length <= 3)) return { road: await proven(road, o.prove), near };
  const stops = [
    ...(await stopsOf(book, [a, met[i]!])),
    road.stops?.at(-1) ?? { host: road.to, place: null, gives: 0 },
  ];
  return {
    road: await proven({ from, to: road.to, of: road.of, map: road.map, stops, sure: true, ways: 1 }, o.prove),
    near,
    fresh: young[i]!,
  };
}

/** Tests: another book means another half. */
export async function roadsAgain(): Promise<void> {
  const old = opened?.out;
  opened = null;
  leads.clear();
  await old?.close();
}
