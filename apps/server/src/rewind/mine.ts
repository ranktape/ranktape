import {
  firstMove,
  monthsBetween,
  movesOf,
  type FirstPage,
  type Rewind,
  type RewindMove,
} from '../../../../packages/shared/src/rewind';
import { db as pg, ownHosts, type Site } from '../db/app';
import { rivalsOf } from '../grow/racing';
import { latestTest } from '../grow/store';
import { library } from '../grow/traffic';
import { publish } from '../live/live';
import type { PushItem } from '@ranktape/engine/traffic';
import { mapName } from '../linkmap/open';
import type { MapPage } from '../getfound/pages';
import { ArchiveBusy } from './archive';
import { ask, askedOf, Full, hostOf, idle, siteOf, type Asked } from './ask';
import { ASKED } from './asks';
import { KINDS, kindOf, type Kind } from './kinds';
import { stepOf } from './step';
import { lastRead, readToday, TooMany, type Today } from './today';
import { config } from '../config';
import { filled } from './shelf';

/**
 * Your website and the ones you'd like to catch, all at the same age. A rival's price list from today says
 * little to somebody four months old; what that rival had at four months says a lot.
 */

/** What the owner added or set by hand. */
interface Kept {
  /** sites to learn from that aren't rivals */
  more?: string[];
  /** the month the owner says it started */
  start?: string;
}
const DOC = 'rewind';
export const MOST_OTHERS = 6;

export interface Other {
  host: string;
  name: string;
  /** added by hand here, so it can be taken away here */
  added: boolean;
  is: Asked['is'];
  /** reading: how many copies are open, of how many */
  done?: number;
  of?: number;
  month?: string;
  tape?: Rewind;
}

export interface MineView {
  host: string;
  /** the month it started, how we know, and its age in months */
  start: string;
  from: 'said' | 'archive' | 'google' | 'here';
  age: number;
  /** we have seen pages of it: before that, nobody can say what it lacks */
  known: boolean;
  /** its own story, when an old copy holds it */
  tape: Rewind | null;
  others: Other[];
  moves: RewindMove[];
  first: RewindMove | null;
  /** a visitor's questions, and what its first page does with each today */
  front: FirstPage;
  /** the shelf of old copies is still filling: 0 to 1 */
  filling: number | null;
  /** this server reads no old copies of the web (config.webMaps), and has none */
  off: boolean;
}

/** Its first page is read again when somebody looks and this much time has passed. */
const AGAIN = 3_600_000;

const monthNow = (now: number) => new Date(now).toISOString().slice(0, 7);
const LINES: Record<string, { name: string; line: string; asks: string; found?: boolean }> = KINDS;

/** The first day anything of this site was seen, by Google or by us. */
async function firstSeen(site: Site): Promise<{ month: string; from: 'google' | 'here' }> {
  const here = monthNow(site.created_at);
  const row = await pg.get<{ first: number | string | null }>(
    'SELECT min(first_seen) AS first FROM site_urls WHERE site_id = ?',
    site.id,
  );
  const seen = row?.first ? monthNow(Number(row.first)) : here;
  return seen < here ? { month: seen, from: 'google' } : { month: here, from: 'here' };
}

/** Every kind of page the owner has now: the month we first knew it, and where it is. */
type Own = Map<Kind, { month: string; at?: string }>;
async function ownKinds(site: Site, today: Today | null): Promise<Own> {
  const [row, urls, test] = await Promise.all([
    pg.get<{ pages: string | null }>('SELECT pages FROM site_maps WHERE site_id = ?', site.id),
    pg.all<{ path: string; first_seen: number | string }>(
      'SELECT path, first_seen FROM site_urls WHERE site_id = ? ORDER BY first_seen LIMIT 5000',
      site.id,
    ),
    latestTest(site.id),
  ]);
  const kinds: Own = new Map();
  const add = (path: string, at: number) => {
    const kind = kindOf({ door: '', path: path.split(/[?#]/)[0]!.replace(/\/$/, '') }, mapName(site.domain));
    const month = monthNow(at);
    // The shortest address is the page itself: "/pricing", not "/pricing/teams".
    const had = kind && kinds.get(kind);
    if (kind)
      kinds.set(kind, {
        month: had && had.month < month ? had.month : month,
        at: had?.at && had.at.length <= path.length ? had.at : path,
      });
  };
  for (const p of row?.pages ? (JSON.parse(row.pages) as MapPage[]) : [])
    if (p.is !== 'broken' && p.is !== 'moved') add(p.path, p.since);
  for (const u of urls) add(u.path, Number(u.first_seen));
  // A small site often says it in a section of its first page, which has no address of its own.
  for (const at of test?.report.pages.find((p) => p.anchors)?.anchors ?? []) {
    const kind = kindOf({ door: '', path: `/${at}` });
    if (kind && !kinds.has(kind)) kinds.set(kind, { month: monthNow(test!.at) });
  }
  for (const kind of Object.keys(today?.answers ?? {}) as Kind[])
    if (!kinds.has(kind)) kinds.set(kind, { month: monthNow(today!.at) });
  return kinds;
}

/**
 * What the first page does with each question: answers it, or leaves it, though a page for it may exist
 * somewhere.
 */
export function firstPage(today: Today | null, own: Map<string, { at?: string }>, reading: boolean): FirstPage {
  const said: Partial<Record<string, string>> = today?.answers ?? {};
  // When it says nothing to us, the pages we know of are all there is to go by.
  const blind = !today || today.empty || Boolean(today.why && !Object.keys(today.answers).length);
  return {
    is: blind ? (reading ? 'reading' : today?.empty ? 'empty' : 'shut') : 'read',
    ...(blind && today?.why ? { why: today.why } : {}),
    ...(!blind && today.drawn ? { drawn: true as const } : {}),
    asks: ASKED.map((kind) => {
      const page = own.get(kind);
      const by = said[kind] ?? (blind ? page?.at : undefined);
      const yours = by || (blind && page) ? 'said' : page?.at ? 'page' : null;
      return {
        kind,
        asks: KINDS[kind].asks,
        name: KINDS[kind].name,
        yours,
        ...(yours === 'page' ? { at: page!.at } : {}),
        ...(by ? { by } : {}),
      };
    }),
  };
}

export async function othersOf(site: Site): Promise<Array<{ host: string; name: string; added: boolean }>> {
  const own = new Set(ownHosts(site).map(mapName));
  const kept = await library.read<Kept>(site.id, DOC, {});
  const all = [
    ...(kept.more ?? []).map((host) => ({ host, name: host, added: true })),
    ...(await rivalsOf(site)).map((r) => ({ host: mapName(r.host), name: r.name, added: false })),
  ];
  const seen = new Set<string>();
  return all
    .filter((o) => siteOf(o.host) && !own.has(o.host) && !seen.has(o.host) && seen.add(o.host))
    .slice(0, MOST_OTHERS);
}

/** Read whoever hasn't been read yet; the screen hears about each. */
function readFor(site: Site, hosts: string[]): void {
  for (const host of hosts) {
    let told = 0;
    void ask(host, () => {
      // A line every so often is enough to see it move.
      if (Date.now() - told < 700) return;
      told = Date.now();
      publish(site.id, 'grow', { type: 'rewind' });
    })
      .catch((e) => {
        if (!(e instanceof Full) && !(e instanceof ArchiveBusy)) console.error('[rewind]', (e as Error).message);
      })
      .finally(() => publish(site.id, 'grow', { type: 'rewind' }));
  }
}

/** Its own first page, read again behind the screen. The screen hears of it only when it says something new. */
function readFirst(site: Site, home: string, had: Today | null): void {
  const said = (t: Today | null) => t && JSON.stringify([t.answers, t.empty, t.drawn, t.why]);
  readToday(home, AGAIN).then(
    (t) => said(t) !== said(had) && publish(site.id, 'grow', { type: 'rewind' }),
    (e: Error) => !(e instanceof TooMany) && console.error('[rewind] a first page', e.message),
  );
}

/** Its first page as we know it now, read again when that was a while ago. */
async function ownFront(site: Site, read: boolean, now: number): Promise<{ kinds: Own; front: FirstPage }> {
  const home = hostOf(site.domain);
  const today = home ? lastRead(home) : null;
  const reading = Boolean(home) && read && (!today || now - today.at > AGAIN);
  if (home && reading) readFirst(site, home, today);
  const kinds = await ownKinds(site, today);
  return { kinds, front: firstPage(today, kinds, reading && !today) };
}

/** Only that: what a new owner's Dashboard shows while nobody has come yet. No other website is read for it. */
export const frontView = async (site: Site, now = Date.now()): Promise<{ host: string; front: FirstPage }> => ({
  host: mapName(site.domain),
  front: (await ownFront(site, true, now)).front,
});

export async function mineView(site: Site, o: { read?: boolean; now?: number } = {}): Promise<MineView> {
  const now = o.now ?? Date.now();
  const host = mapName(site.domain);
  const local = !siteOf(host);
  const [kept, seen, { kinds, front }, list] = await Promise.all([
    library.read<Kept>(site.id, DOC, {}),
    firstSeen(site),
    ownFront(site, o.read !== false, now),
    othersOf(site),
  ]);

  const unread: string[] = [];
  const state = (h: string): Asked | null => {
    const a = askedOf(h);
    if (!a) unread.push(h);
    return a;
  };
  const own = local ? null : state(host);
  const tape = own?.is === 'told' ? own.tape : null;
  const others = list.map(({ host: h, name, added }): Other => {
    const a = state(h);
    if (!a) return { host: h, name, added, is: 'reading' };
    if (a.is === 'told') return { host: h, name, added, is: 'told', tape: a.tape };
    if (a.is === 'reading') return { host: h, name, added, is: 'reading', ...(a.told ?? {}) };
    return { host: h, name, added, is: a.is };
  });
  if (o.read !== false && unread.length) readFor(site, unread);

  const start = kept.start ?? (tape && tape.born < seen.month ? tape.born : seen.month);
  const from = kept.start ? 'said' : tape && tape.born < seen.month ? 'archive' : seen.from;
  const age = Math.max(0, monthsBetween(start, monthNow(now)));
  const yours = new Map<string, number>();
  for (const [k, { month }] of kinds) yours.set(k, Math.max(0, monthsBetween(start, month)));
  for (const p of tape?.parts ?? [])
    if (p.kind && p.age < (yours.get(p.kind) ?? Infinity)) yours.set(p.kind, Math.max(0, monthsBetween(start, p.at)));
  // One page more than the first: a site we know only the front of may have everything.
  const known = yours.size > 0;
  const moves = movesOf(
    age,
    yours,
    others.flatMap((x) => (x.tape ? [{ host: x.host, name: x.name, tape: x.tape }] : [])),
    LINES,
  );
  const filling = [own, ...others].find((a) => a?.is === 'filling');
  const view: MineView = {
    off: !config.webMaps && !filled().copies,
    host,
    start,
    from,
    age,
    known,
    tape,
    others,
    moves,
    first: firstMove(moves),
    front,
    filling: filling ? ((own as { share?: number } | null)?.share ?? 0) : null,
  };
  // Said only when everybody has been read: half a list would say one thing today and another tomorrow.
  if (
    !unread.length &&
    ![own, ...others].some((a) => a && (a.is === 'reading' || a.is === 'filling' || a.is === 'busy'))
  )
    await keepStep(site, view);
  return view;
}

async function keepStep(site: Site, v: MineView): Promise<void> {
  const [had, states] = await Promise.all([
    library.read<PushItem | null>(site.id, 'rewindstep', null),
    library.read<Record<string, { state: string }>>(site.id, 'states', {}),
  ]);
  const step = stepOf(v, (id) => states[id]?.state === 'skip');
  if (JSON.stringify(step) === JSON.stringify(had)) return;
  await library.write(site.id, 'rewindstep', step);
  publish(site.id, 'grow', { type: 'traffic' });
}

/**
 * Tonight's look, for the night crew (night/night.ts): who has been read is laid beside this site, and the
 * ones nobody has read yet are read for the next night. Only while nobody is waiting for a story: visitors go
 * first.
 */
export async function lookTonight(site: Site, now = Date.now()): Promise<void> {
  const home = hostOf(site.domain);
  if (home)
    await readToday(home, 20 * AGAIN).catch(
      (e: Error) => !(e instanceof TooMany) && console.error('[rewind] a first page', e.message),
    );
  const v = await mineView(site, { read: false, now });
  readFor(
    site,
    [
      ...(v.tape || v.filling !== null ? [] : [v.host]),
      ...v.others.filter((o) => o.is === 'reading' && o.done === undefined).map((o) => o.host),
    ]
      .filter((h) => siteOf(h))
      .slice(0, idle()),
  );
}

/** Learn from one more site, or stop. */
export async function setMore(site: Site, typed: string, on: boolean): Promise<void> {
  const host = siteOf(typed);
  if (!host) throw new Error('That doesn’t look like a website. Try something like lovable.dev.');
  const kept = await library.read<Kept>(site.id, DOC, {});
  const more = (kept.more ?? []).filter((h) => h !== host);
  if (on && more.length >= MOST_OTHERS) throw new Error(`${MOST_OTHERS} at a time. Take one away first.`);
  await library.write(site.id, DOC, { ...kept, more: on ? [host, ...more] : more } satisfies Kept);
}

export async function setStart(site: Site, month: string | null, now = Date.now()): Promise<void> {
  if (month !== null && (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(month) || month > monthNow(now)))
    throw new Error('Pick the month it started.');
  const { start: _, ...kept } = await library.read<Kept>(site.id, DOC, {});
  await library.write(site.id, DOC, { ...kept, ...(month ? { start: month } : {}) } satisfies Kept);
}
