import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KeptDomain } from '@ranktape/shared';
import { config } from '../config';
import { db } from '../db/sql';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import { USER_AGENT } from '../growth/safe-fetch';
import { rivalsOf } from '../grow/racing';
import { library } from '../grow/traffic';
import { publish } from '../live/live';
import { activeJob, defineJob, enqueue, jobOf, type Job, type JobContext } from '../ops/queue';
import { onSharedHost } from '../proxy/proxy';
import { theBook } from './book';
import { bestFirst } from './domain';
import { mapName } from './open';
import { newestMap, type Answer, type Ask, type Place, type Reading } from './read';
import { whoAreThey, type Who } from './who';

/**
 * The Map: the sites that link to your rivals and not to you, from Common Crawl's free link map.
 *
 * A server without that disk streams the map's 8 GB and answers every site at once: at most one reading a
 * day, and none on a day nobody waits. A site waits when its rivals changed or when a newer map is out (about
 * one a month). The answer is kept with the site's other Grow documents.
 */

/**
 * An answer made another way than now is asked for again. 2: places by how likely and how much, not by how
 * telling.
 */
const MADE = 2;

export interface KeptLinkMap {
  v?: number;
  map: string;
  at: number;
  own: string;
  rivals: string[];
  /** what the owner calls each rival, by its host here */
  names: Record<string, string>;
  /** how many sites the map holds */
  sites: number;
  links: Answer['links'];
  theirs: number;
  both: number;
  yours: number;
  places: Array<Place & Who & Read>;
}

/**
 * What the night crew learned by reading the place itself (night/find.ts). A newer map doesn't know it: it is
 * kept.
 */
interface Read {
  /** the very page that names the rivals */
  page?: { url: string; title: string };
  /** it asks money for being on it: never offered, a bought link gets a site punished */
  paid?: boolean;
}

interface LastReading {
  /** when Common Crawl was last asked, whether or not anybody was waiting */
  at: number;
  map: string;
  sites: number;
  /** sites answered, and how long it took */
  answered: number;
  tookS: number;
}

const DAY = 86_400_000;
const LAST = 'linkmap:last';
/** Between two readings. A little under a day, so it doesn't creep later every day. */
export const REST_MS = 20 * 3_600_000;
/** Places kept for one site: more than anybody works through before the next map. */
const PLACES_KEPT = 150;
/**
 * The first places of each site are introduced by name (who.ts), and this many front pages are opened in one
 * reading.
 */
export const INTRODUCED = 24;
const DOORS_A_READING = 5_000;
/** Sites one reading answers for. The rest go first the next day. */
const SITES_A_READING = 20_000;
/**
 * The reader needs about 300 MB, and 200 MB with the book. With less than this free it waits: the server's
 * own work comes first.
 */
const NEEDS = 500e6;
const NEEDS_BOOK = 230e6;
/** One website's reading that failed is tried again, but not at every look at the screen. */
const AGAIN_MS = 10 * 60_000;

const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Who a site asks about, or null when it has no rivals yet. A made-up address is on nobody's map. */
export async function askOf(site: Site): Promise<Named | null> {
  if (site.domain.endsWith('.local')) return null;
  const own = mapName(site.domain);
  const names: Record<string, string> = {};
  for (const r of await rivalsOf(site)) if (mapName(r.host) !== own) names[mapName(r.host)] ??= r.name;
  const rivals = Object.keys(names);
  return rivals.length ? { id: site.id, own, rivals, names } : null;
}

/** Everybody the newest map hasn't answered yet, with the rivals they have now. */
export async function waitingFor(map: string): Promise<Named[]> {
  // Only a site with one of these can have rivals (grow/racing.ts, rivalsOf). Never answered first, then the
  // oldest.
  const rows = await db.all<{ site_id: string }>(
    `SELECT g.site_id, max(CASE WHEN g.doc = 'linkmap' THEN g.at ELSE 0 END) AS read_at FROM grow_library g
     WHERE g.doc IN ('gaps', 'profile', 'linkmap') GROUP BY g.site_id ORDER BY read_at ASC, g.site_id ASC`,
  );
  const asks: Named[] = [];
  for (const { site_id } of rows) {
    const site = getSite(site_id);
    const ask = site ? await behind(site, map) : null;
    if (!ask) continue;
    asks.push(ask);
    if (asks.length >= SITES_A_READING) break;
  }
  return asks;
}

type Reader = (map: string, asks: Ask[], ctx: Pick<JobContext, 'signal' | 'progress'>) => Promise<Reading>;

/**
 * Memory a new program could have, from Linux's own count. "Free" would be wrong: Linux lends idle memory to
 * its disk cache and takes it back when asked, so a healthy server has hardly any free. Null where there is
 * no such count: somebody's own computer.
 */
export function memoryLeft(
  count = existsSync('/proc/meminfo') ? readFileSync('/proc/meminfo', 'utf8') : '',
): number | null {
  const kb = /^MemAvailable:\s+(\d+) kB/m.exec(count)?.[1];
  return kb ? Number(kb) * 1024 : null;
}

/**
 * The reading, in a program of its own, last in line for the processor. `LINKMAP_FROM`: another copy of the
 * files.
 */
export const readApart: Reader = async (map, asks, ctx) => {
  const left = memoryLeft();
  const book = theBook();
  const dir = book?.meta.map === map ? book.dir : undefined;
  const needs = dir ? NEEDS_BOOK : NEEDS;
  if (left !== null && left < needs)
    throw new Error(`the link map waits: ${Math.round(left / 1e6)} MB of memory is left and it needs ${needs / 1e6}`);
  const p = Bun.spawn(['nice', '-n', '19', process.execPath, '--smol', join(import.meta.dir, 'pass.ts')], {
    // Nothing of ours goes with it: no keys, no database address.
    env: { PATH: process.env.PATH ?? '', NODE_ENV: process.env.NODE_ENV ?? '' },
    stdin: new Blob([
      JSON.stringify({
        map,
        asks,
        book: dir,
        agent: USER_AGENT,
        most: PLACES_KEPT,
        from: process.env.LINKMAP_FROM || undefined,
      }),
    ]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stop = () => p.kill();
  ctx.signal.addEventListener('abort', stop, { once: true });
  let last = '';
  const listen = (async () => {
    const dec = new TextDecoder();
    for await (const piece of p.stderr as unknown as AsyncIterable<Uint8Array>) {
      for (const line of dec.decode(piece, { stream: true }).split('\n').filter(Boolean)) {
        if (line.startsWith('at ')) ctx.progress({ at: line.slice(3) });
        else {
          last = line.slice(0, 300);
          console.warn(last);
        }
      }
    }
  })();
  try {
    const text = await new Response(p.stdout).text();
    const code = await p.exited;
    await listen;
    if (code !== 0) throw new Error(`the link map's reader stopped (${code})${last ? `: ${last}` : ''}`);
    return JSON.parse(text) as Reading;
  } finally {
    ctx.signal.removeEventListener('abort', stop);
  }
};

/** Names and one line for the places people will see first. The answer is already on the screen by then. */
async function introduce(siteIds: string[], signal: AbortSignal): Promise<void> {
  const first = new Map<string, string[]>();
  const doors = new Set<string>();
  for (const id of siteIds) {
    const doc = await library.read<KeptLinkMap | null>(id, 'linkmap', null);
    const hosts = (doc?.places ?? [])
      .slice(0, INTRODUCED)
      .map((p) => p.host)
      .filter((h) => doors.has(h) || doors.size < DOORS_A_READING);
    for (const h of hosts) doors.add(h);
    first.set(id, hosts);
  }
  const who = await whoAreThey([...doors], undefined, signal);
  for (const [id, hosts] of first) {
    // Read again: the owner may have changed rivals in between, and a newer answer must not be written over.
    const doc = await library.read<KeptLinkMap | null>(id, 'linkmap', null);
    if (!doc || !hosts.length) continue;
    await library.write(id, 'linkmap', {
      ...doc,
      places: doc.places.map((p) => ({ ...p, ...(who.get(p.host) ?? {}) })),
    } satisfies KeptLinkMap);
    publish(id, 'grow', { type: 'linkmap' });
  }
}

let reader: Reader = readApart;
let newest = () => newestMap({ agent: USER_AGENT });
/** Tests bring their own map. */
export function linkMapForTests(r: Reader | null, n: typeof newest | null = null): void {
  reader = r ?? readApart;
  newest = n ?? (() => newestMap({ agent: USER_AGENT }));
}

export async function readForAll(ctx: Pick<JobContext, 'signal' | 'progress'>, now = Date.now()): Promise<number> {
  const map = await newest();
  const asks = await waitingFor(map.id);
  if (!asks.length) {
    // Kept too: without it the next look would be in half an hour, and every half hour after.
    await kvSet(LAST, { at: now, map: map.id, sites: map.sites, answered: 0, tookS: 0 } satisfies LastReading);
    return 0;
  }
  const started = Date.now();
  // Noted before it starts: a reading that fails isn't tried again and again on somebody else's free server.
  await kvSet(LAST, { at: now, map: map.id, sites: map.sites, answered: 0, tookS: 0 } satisfies LastReading);
  const { r, done } = await answerAll(map.id, asks, ctx);
  const answered = done.length;
  await kvSet(LAST, {
    at: now,
    map: r.map,
    sites: r.sites,
    answered,
    tookS: Math.round((Date.now() - started) / 1000),
  } satisfies LastReading);
  console.log(
    `[linkmap] ${r.map}: ${r.sites.toLocaleString('en-US')} sites and ${r.given.toLocaleString('en-US')} links read for ${answered} of our sites in ${Math.round((Date.now() - started) / 60_000)} min`,
  );
  await introduce(done, ctx.signal);
  return answered;
}

type Named = Ask & { names: Record<string, string> };

/** Reads the map for these websites and keeps each one's answer. Which of them were answered. */
async function answerAll(
  map: string,
  asks: Named[],
  ctx: Pick<JobContext, 'signal' | 'progress'>,
): Promise<{ r: Reading; done: string[] }> {
  const r = await reader(
    map,
    asks.map(({ id, own, rivals }) => ({ id, own, rivals })),
    ctx,
  );
  const byId = new Map(asks.map((a) => [a.id, a]));
  const done: string[] = [];
  for (const { id, ...a } of r.answers) {
    const ask = byId.get(id);
    if (!ask || !getSite(id)) continue;
    const [had, domain] = await Promise.all([
      library.read<KeptLinkMap | null>(id, 'linkmap', null),
      library.read<KeptDomain | null>(id, 'domain', null),
    ]);
    const before = new Map(had?.places.map((p) => [p.host, p]));
    const book = theBook();
    const own = domain?.host === ask.own && domain.map === r.map ? domain.base : null;
    // carrd.co is a hundred thousand people's websites, not one place somebody could write to.
    const met = a.places.filter((p) => !onSharedHost(`somebody.${p.host}`));
    const places = (
      book?.meta.map === r.map
        ? bestFirst(book, met, a.links, {
            score: own?.score ?? book.meta.base,
            links: own?.links ?? a.links[ask.own] ?? 0,
          })
        : met
    ).map((p) => {
      const { page, paid } = before.get(p.host) ?? {};
      return { ...p, ...(page ? { page } : {}), ...(paid ? { paid } : {}) };
    });
    await library.write(id, 'linkmap', {
      v: MADE,
      map: r.map,
      at: Date.now(),
      own: ask.own,
      rivals: ask.rivals,
      names: ask.names,
      sites: r.sites,
      ...a,
      places,
    } satisfies KeptLinkMap);
    publish(id, 'grow', { type: 'linkmap' });
    done.push(id);
  }
  return { r, done };
}

/** What a website should ask the book, when the answer it has is missing, or older than its rivals or the map. */
async function behind(site: Site, map: string): Promise<Named | null> {
  const ask = await askOf(site);
  if (!ask) return null;
  const had = await library.read<KeptLinkMap | null>(site.id, 'linkmap', null);
  return had && had.v === MADE && had.map === map && had.own === ask.own && same(had.rivals, ask.rivals) ? null : ask;
}

/**
 * The answer for one website, on its way as soon as somebody wants it: the owner opened the screen, or named
 * a rival, or its day began (watch.ts). True while it is being worked out.
 */
export async function askMap(site: Site, now = Date.now()): Promise<boolean> {
  const book = theBook(now);
  if (!book || !(await behind(site, book.meta.map))) return false;
  const id = `linkmap:${site.id}`;
  const last = await jobOf(id);
  if (last?.state === 'failed' && now - last.updatedAt < AGAIN_MS) return false;
  await enqueue('linkmap', { id, siteId: site.id }, now);
  return true;
}

async function readForOne(site: Site, ctx: Pick<JobContext, 'signal' | 'progress'>): Promise<void> {
  const book = theBook();
  const ask = book && (await behind(site, book.meta.map));
  if (!book || !ask) return;
  const { done } = await answerAll(book.meta.map, [ask], ctx);
  await introduce(done, ctx.signal);
}

// what the screen and the owner's AI see

export interface LinkMapView {
  /**
   * off: this server reads no maps. no-rivals: nobody to compare with. waiting: next in line. reading: now.
   * ready: here it is.
   */
  state: 'off' | 'no-rivals' | 'waiting' | 'reading' | 'ready';
  /** the rivals the site has now; the answer below may be older than the last change */
  rivals: Array<{ name: string; host: string }>;
  /** waiting: the earliest the next reading starts */
  next: number | null;
  /** reading: how far, 0 to 1, and how many sites the map holds */
  share: number | null;
  soon: boolean;
  sites: number | null;
  read: Omit<KeptLinkMap, 'places'> | null;
  /** rivals the answer doesn't know yet: they are in the next reading */
  added: string[];
}

export async function linkMapView(site: Site, now = Date.now()): Promise<LinkMapView> {
  const [rivals, doc, last, job] = await Promise.all([
    rivalsOf(site),
    library.read<KeptLinkMap | null>(site.id, 'linkmap', null),
    kvGet<LastReading>(LAST),
    activeJob('linkmap'),
  ]);
  const ask = await askOf(site);
  const added = doc ? (ask?.rivals ?? []).filter((h) => !doc.rivals.includes(h)) : [];
  const { places: _, ...read } = doc ?? { places: [] };
  const book = theBook(now);
  const base = {
    sites: book?.meta.sites ?? last?.sites ?? null,
    rivals,
    read: doc ? (read as Omit<KeptLinkMap, 'places'>) : null,
    added,
    soon: book !== null,
  };
  if (book) {
    // Missing, or behind the rivals or the map: somebody looks, so it is worked out now.
    const working = await askMap(site, now);
    if (doc) return { ...base, state: 'ready', next: null, share: null };
    if (!rivals.length) return { ...base, state: 'no-rivals', next: null, share: null };
    return { ...base, state: working ? 'reading' : 'waiting', next: null, share: null };
  }
  const next = Math.max(now, (last?.at ?? 0) + REST_MS);
  if (doc) return { ...base, state: 'ready', next: added.length ? next : null, share: null };
  if (!config.webMaps) return { ...base, state: 'off', next: null, share: null };
  if (!rivals.length) return { ...base, state: 'no-rivals', next: null, share: null };
  if (job?.state === 'running') return { ...base, state: 'reading', next: null, share: shareOf(job.progress) };
  return { ...base, state: 'waiting', next, share: null };
}

/** "edges 750000000" of about 1.5 billion: the links are nearly all of the work. */
function shareOf(p: Record<string, unknown> | null): number | null {
  const m = /^(\w+) (\d+)$/.exec(String(p?.at ?? ''));
  if (!m) return 0;
  if (m[1] !== 'edges') return m[1] === 'vertices' ? 0.15 : 0.02;
  return Math.min(0.99, 0.15 + (0.85 * Number(m[2])) / 1.6e9);
}

// One try a day: `REST_MS` holds the next one back whether this one worked or not.
defineJob('linkmap', {
  run: async (job: Job, ctx) => {
    const site = job.siteId ? getSite(job.siteId) : null;
    if (site) await readForOne(site, ctx);
    else if (!job.siteId) await readForAll(ctx);
  },
  concurrency: 1,
  leaseMs: 120_000,
  maxTries: 1,
  timeoutMs: 3 * 3_600_000,
});

/**
 * Send a reading when somebody waits and the last one is long enough ago. Asks nobody outside when nobody
 * waits.
 */
export async function planLinkMap(now = Date.now()): Promise<boolean> {
  if (!config.webMaps || theBook(now)) return false;
  const last = await kvGet<LastReading>(LAST);
  if (last && now - last.at < REST_MS) return false;
  // Against the map we read last: a site that is new or has new rivals waits. A newer map is looked for once
  // a week.
  const waits = last && now - last.at < 7 * DAY ? (await waitingFor(last.map)).length > 0 : true;
  if (!waits) return false;
  return (await enqueue('linkmap', { id: 'linkmap' }, now)).added;
}

export function startLinkMap(): () => void {
  const tick = () => void planLinkMap().catch((e) => console.error('[linkmap] plan', (e as Error).message));
  const first = setTimeout(tick, 3 * 60_000);
  const timer = setInterval(tick, 30 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
