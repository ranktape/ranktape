import { deflateSync, inflateSync } from 'node:zlib';
import type { Rewind } from '../../../../packages/shared/src/rewind';
import { isPublicDomain } from '../attribution/posts';
import { mapName } from '../linkmap/open';
import { copiesIn } from './catalogue';
import { READER } from './front';
import { rewind, type Told } from './rewind';
import { askedFor, ENOUGH, filled, theShelf } from './shelf';

const VERSION = 8;
const TOLD_BY = VERSION * 1000 + READER;
const AT_ONCE = 2;
const MOST_WAITING = 24;

export type Asked =
  | { is: 'told'; tape: Rewind }
  | { is: 'never' }
  | { is: 'reading'; told: Told | null }
  | { is: 'filling'; share: number }
  | { is: 'busy' };

export function hostOf(typed: string): string | null {
  const text = typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^[^/@]*@/, '');
  const host = text.split(/[/?#:]/)[0]!.replace(/\.$/, '');
  if (host.length > 100 || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host)) return null;
  return isPublicDomain(mapName(host)) ? host.replace(/^www\./, '') : null;
}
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

function toldBefore(site: string): Rewind | null | undefined {
  const db = theShelf();
  const r = db.query('SELECT version, copies, body FROM told WHERE site = ?').get(site) as {
    version: number;
    copies: number;
    body: Uint8Array | null;
  } | null;
  if (!r || r.version !== TOLD_BY || r.copies !== copiesIn(db).length) return undefined;
  return r.body ? (JSON.parse(inflateSync(r.body).toString('utf8')) as Rewind) : null;
}

export function askedOf(site: string): Asked | null {
  const had = toldBefore(site);
  if (had !== undefined) return had ? { is: 'told', tape: had } : { is: 'never' };
  const g = going.get(site);
  if (g) return { is: 'reading', told: g.last };
  const { share } = filled();
  return share < ENOUGH ? { is: 'filling', share } : null;
}

export const idle = (): number => (line.length ? 0 : Math.max(0, AT_ONCE - working));

export class Full extends Error {
  constructor() {
    super('Many people are rewinding right now. Try again in a minute.');
  }
}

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
