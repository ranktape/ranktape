import { deflateSync, inflateSync } from 'node:zlib';
import type { Rewind } from '../../../../packages/shared/src/rewind';
import { isPublicDomain } from '../attribution/posts';
import { mapName } from '../linkmap/open';
import { copiesIn } from './catalogue';
import { READER } from './front';
import { rewind, type Told } from './rewind';
import { askedFor, ENOUGH, filled, theShelf } from './shelf';

/**
 * Asking for a website's story. Everybody who asks for the same one waits together, two are read at a time
 * for the whole server, and a story once told is kept until there is a newer copy of the web to add to it.
 */

/** Told again when how a story is made changes, or how a first page is read. */
const VERSION = 8;
const TOLD_BY = VERSION * 1000 + READER;
const AT_ONCE = 2;
const MOST_WAITING = 24;

export type Asked =
  | { is: 'told'; tape: Rewind }
  /** no old copy holds it */
  | { is: 'never' }
  /** being read, or in line for it */
  | { is: 'reading'; told: Told | null }
  /** the shelf is still filling, after a fresh start */
  | { is: 'filling'; share: number }
  /** too many are waiting, or the archive asked us to rest */
  | { is: 'busy' };

/** The website somebody typed: its address without "www." and what follows it. Null: not one anybody can open. */
export function hostOf(typed: string): string | null {
  const text = typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^[^/@]*@/, '');
  const host = text.split(/[/?#:]/)[0]!.replace(/\.$/, '');
  // The last part is a word (.com, .xn--p1ai), never a number: 127.0.0.1 is no website.
  if (host.length > 100 || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host)) return null;
  return isPublicDomain(mapName(host)) ? host.replace(/^www\./, '') : null;
}
/** The same one as the archive knows it: whole domains, and free addresses as they are. */
export function siteOf(typed: string): string | null {
  const host = hostOf(typed);
  return host && mapName(host);
}

interface Going {
  hears: Set<(t: Told) => void>;
  last: Told | null;
  end: Promise<Rewind | null>;
}
const going = new Map<string, Going>();
let working = 0;
const line: Array<() => void> = [];

/**
 * The story as it was told last, if no newer copy came since. `undefined`: not told yet. Null: never seen by
 * any copy.
 */
export function toldBefore(site: string): Rewind | null | undefined {
  const db = theShelf();
  const r = db.query('SELECT version, copies, body FROM told WHERE site = ?').get(site) as {
    version: number;
    copies: number;
    body: Uint8Array | null;
  } | null;
  if (!r || r.version !== TOLD_BY || r.copies !== copiesIn(db).length) return undefined;
  return r.body ? (JSON.parse(inflateSync(r.body).toString('utf8')) as Rewind) : null;
}

/** What there is to say about a site now, without waiting and without asking anybody. */
export function askedOf(site: string): Asked | null {
  const had = toldBefore(site);
  if (had !== undefined) return had ? { is: 'told', tape: had } : { is: 'never' };
  const g = going.get(site);
  if (g) return { is: 'reading', told: g.last };
  const { share } = filled();
  return share < ENOUGH ? { is: 'filling', share } : null;
}

/** How many more could be read right now without anybody waiting for it. */
export const idle = (): number => (line.length ? 0 : Math.max(0, AT_ONCE - working));

export class Full extends Error {
  constructor() {
    super('Many people are rewinding right now. Try again in a minute.');
  }
}

/** Read a site's story, or join whoever is reading it already. `hear` is told of every copy as it is opened. */
export async function ask(site: string, hear?: (t: Told) => void): Promise<Rewind | null> {
  askedFor(theShelf(), site);
  const had = toldBefore(site);
  if (had !== undefined) return had;
  let g = going.get(site);
  if (!g) {
    if (line.length >= MOST_WAITING) throw new Full();
    const mine: Going = { hears: new Set(), last: null, end: null as unknown as Promise<Rewind | null> };
    mine.end = (async () => {
      if (working >= AT_ONCE) await new Promise<void>((go) => line.push(go));
      working++;
      try {
        const db = theShelf();
        const copies = copiesIn(db).length;
        const tape = await rewind(db, site, {
          tell: (t) => {
            mine.last = t;
            for (const h of mine.hears) h(t);
          },
        });
        db.query('INSERT OR REPLACE INTO told (site, version, copies, body) VALUES (?, ?, ?, ?)').run(
          site,
          TOLD_BY,
          copies,
          tape ? deflateSync(JSON.stringify(tape)) : null,
        );
        return tape;
      } finally {
        working--;
        going.delete(site);
        line.shift()?.();
      }
    })();
    // Somebody always hears how it ended; when nobody waits any more, the log does.
    mine.end.catch((e) => console.warn(`[rewind] a story could not be read: ${(e as Error).message}`));
    going.set(site, mine);
    g = mine;
  }
  if (hear) {
    g.hears.add(hear);
    if (g.last) hear(g.last);
  }
  try {
    return await g.end;
  } finally {
    if (hear) g.hears.delete(hear);
  }
}
