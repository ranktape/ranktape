import { deflateSync, inflateSync } from 'node:zlib';
import type { Database } from 'bun:sqlite';
import { monthsBetween, type Rewind } from '../../../../packages/shared/src/rewind';
import { ArchiveBusy, frontPage, pagesIn, span, type Kept } from './archive';
import { copiesIn, copyId, find, type Block } from './catalogue';
import { READER, type Front } from './front';
import { gently } from '../lib/gently';
import { tapeOf, type Copy } from './tape';
import type { Page } from './kinds';

export function monthOf(no: number): string {
  const [year, week] = [Math.floor(no / 100), no % 100];
  const d = new Date(Date.UTC(year, 0, 1 + (week - 1) * 7 + 3));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const nth = (no: number): number => {
  const [y, m] = monthOf(no).split('-').map(Number) as [number, number];
  return y * 12 + m;
};

const OPENED = 3;
const CLOSE = 30;
const THEN_EVERY = 5;
const MOST = 44;

export function openShelf(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS held (site TEXT NOT NULL, no INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY (site, no)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS told (site TEXT PRIMARY KEY, version INTEGER NOT NULL, copies INTEGER NOT NULL, body BLOB) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS today (site TEXT PRIMARY KEY, by INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS asked (site TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;`);
}

interface Held {
  pages: Page[];
  about?: number;
  front?: Front | null;
  by?: number;
}
const packed = (h: Held) => deflateSync(JSON.stringify(h));
const opened = (b: Uint8Array) => JSON.parse(inflateSync(b).toString('utf8')) as Held;

function heldIn(db: Database, site: string, no: number): Held | null {
  const r = db.query('SELECT body FROM held WHERE site = ? AND no = ?').get(site, no) as { body: Uint8Array } | null;
  const h = r && opened(r.body);
  return h && !(h.front && h.by !== READER) ? h : null;
}

export function chosen(blocks: Block[]): Block[] {
  if (blocks.length <= OPENED) return blocks;
  return Array.from({ length: OPENED }, (_, i) => blocks[Math.round((i * (blocks.length - 1)) / (OPENED - 1))]!);
}

async function look(db: Database, site: string, no: number, signal?: AbortSignal): Promise<Held> {
  const had = heldIn(db, site, no);
  if (had) return had;
  const [lo, hi] = span(site);
  const { blocks, more } = find(db, no, lo, hi);
  const few = chosen(blocks);
  const { pages, home } = few.length
    ? await pagesIn(copyId(no), few, site, signal)
    : { pages: [], home: null as (Kept & { at: string }) | null };
  let front: Front | null = null;
  if (home) {
    try {
      front = await frontPage(home, site, signal);
    } catch (e) {
      if (e instanceof ArchiveBusy || signal?.aborted) throw e;
      console.warn(`[rewind] a front page in ${no} could not be read:`, (e as Error).message);
    }
  }
  const h: Held = { pages, front, by: READER };
  if (blocks.length + more > few.length && pages.length)
    h.about = Math.round((pages.length / few.length) * (blocks.length + more));
  db.query('INSERT OR REPLACE INTO held (site, no, body) VALUES (?, ?, ?)').run(site, no, packed(h));
  return h;
}

export async function copiesFor(
  all: number[],
  holds: (no: number) => Promise<boolean>,
  since: string | null = null,
): Promise<number[]> {
  const from = since ? since.split('-').map(Number) : null;
  const usable = from ? all.filter((no) => nth(no) >= from[0]! * 12 + from[1]!) : all;
  if (!usable.length) return [];
  let hi = -1;
  for (const back of [0, 1, 2, 4, 8, 13, 20, 30, 45]) {
    const i = usable.length - 1 - back;
    if (i < 0) break;
    if (await holds(usable[i]!)) {
      hi = i;
      break;
    }
  }
  if (hi < 0) return [];
  let lo = -1;
  let first = hi;
  while (first - lo > 1) {
    const mid = (first + lo) >> 1;
    if ((await holds(usable[mid]!)) || (mid + 1 < first && (await holds(usable[mid + 1]!)))) first = mid;
    else lo = mid;
  }
  for (const back of [9, 24]) {
    const i = first - back;
    if (i >= 0 && (await holds(usable[i]!))) first = i;
  }
  const born = nth(usable[first]!);
  const out: number[] = [];
  let last = -99;
  for (const no of usable.slice(Math.max(0, first - 1))) {
    const m = nth(no);
    const close = m - born <= CLOSE;
    if (close ? m > last || out.length === 0 : m - last >= THEN_EVERY) {
      out.push(no);
      last = m;
    }
  }
  const newest = usable[hi]!;
  if (!out.includes(newest)) out.push(newest);
  if (out.length <= MOST) return out;
  const whole = out.filter((no) => nth(no) - born <= 12);
  const rest = out.slice(whole.length);
  const room = MOST - whole.length;
  return [...whole, ...Array.from({ length: room }, (_, i) => rest[Math.round((i * (rest.length - 1)) / (room - 1))]!)];
}

export interface Told {
  done: number;
  of: number;
  month: string;
}

export async function rewind(
  db: Database,
  site: string,
  o: {
    signal?: AbortSignal;
    tell?: (t: Told) => void;
    since?: string | null;
    places?: (site: string) => Array<{ month: string; place: number }>;
  } = {},
): Promise<Rewind | null> {
  const all = copiesIn(db);
  const holds = async (no: number) => (await look(db, site, no, o.signal)).pages.length > 0;
  const nos = await copiesFor(all, holds, o.since);
  if (!nos.length) return null;
  const copies = new Map<number, Copy>();
  let done = 0;
  const left = [...nos];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let no = left.shift(); no !== undefined; no = left.shift()) {
        const h = await look(db, site, no, o.signal);
        copies.set(no, { no, month: monthOf(no), pages: h.pages, about: h.about, front: h.front });
        done++;
        o.tell?.({ done, of: nos.length, month: monthOf(no) });
      }
    }),
  );
  const extra = (db.query('SELECT no FROM held WHERE site = ? ORDER BY no').all(site) as { no: number }[])
    .map((r) => r.no)
    .filter((no) => !copies.has(no) && no >= nos[0]!);
  for (const no of extra) {
    const h = heldIn(db, site, no);
    if (h) copies.set(no, { no, month: monthOf(no), pages: h.pages, about: h.about, front: h.front });
    await new Promise<void>((go) => setImmediate(go));
  }
  const tape = await gently(
    tapeOf(
      site,
      [...copies.values()].sort((a, b) => a.no - b.no),
      o.places?.(site) ?? [],
    ),
  );
  const theirs = nos.find((no) => copies.get(no)!.pages.length > 0);
  if (tape && theirs && !o.since && monthsBetween(monthOf(theirs), tape.born) > THEN_EVERY)
    return rewind(db, site, { ...o, since: tape.born });
  return tape;
}
