import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import {
  askTyped,
  checkTyped,
  customerIn,
  customerKey,
  gapsOf,
  LATEST_MAP,
  makeSuggester,
  openMap,
  pageKey,
  rootsOf,
  websitesWith,
  type Gap,
  type Gaps,
} from '@ranktape/engine';
import { config } from '../config';
import type { Site } from '../db/app';
import { searchesOf } from '../gsc/sift';
import { USER_AGENT } from '../growth/safe-fetch';
import { orElse, tell } from '../lib/fellback';
import { publish } from '../live/live';
import { engineFetcher } from './fetcher';
import { marketOf } from './market';
import { getProfile } from './profile';
import { latestTest } from './store';
import { library, ours } from './traffic';

export interface Spot extends Gap {
  /** in the last 90 days Google showed them this often, at this place, with this page: null when it didn't */
  shown?: { times: number; place: number; page: string };
  /** a customer whose page brought sales here before */
  paid?: true;
}
export interface Buyer {
  who: string;
  sales: number;
  visits: number;
}
export interface Spots {
  thing: string;
  at: number;
  /** Google shows them for it, few have made the page, and theirs is about something else */
  near: Spot[];
  /** people type it, and few have made the page */
  open: Spot[];
  /** people type it, and many have */
  crowded: Spot[];
  /** customers who came by a page made for them: those that brought sales first */
  buyers: Buyer[];
  crawl: string;
  read: number;
}
export interface SpotsView {
  /** the map is on this server, or can be fetched */
  on: boolean;
  busy: boolean;
  /** why there is nothing to show, in the owner's words */
  why: string;
  /** other things this website sells, to look at with a press */
  things: string[];
  spots: Spots | null;
}
interface Kept {
  v: 2;
  map: string;
  spots: Spots | null;
  why: string;
  at: number;
}

const MONTH = 30 * 86_400_000;
const OPEN = 24;
const NEAR = 8;

// the map's file

/** Bytes that stay free on the disk: visits are saved on it too. */
const LEAVE = 2e9;
let fetching: Promise<string> | null = null;
const mapAt = (): string => process.env.RANKTAPE_MAP || join(config.dataDir, 'maps', LATEST_MAP.file);
const mapThere = (): boolean => existsSync(mapAt());

/** Once, by whoever asks first; the others wait for the same one. */
export function mapFile(): Promise<string> {
  const file = mapAt();
  if (existsSync(file)) return Promise.resolve(file);
  fetching ??= (async () => {
    const dir = join(config.dataDir, 'maps');
    mkdirSync(dir, { recursive: true });
    const { bavail, bsize } = statfsSync(dir);
    if (bavail * bsize < LEAVE) throw new Error('the disk is too full for the map');
    const res = await fetch(LATEST_MAP.url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw new Error(`the map answered ${res.status}`);
    const got = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(got).digest('hex') !== LATEST_MAP.sha256)
      throw new Error('the map arrived damaged');
    await Bun.write(`${file}.part`, got);
    renameSync(`${file}.part`, file);
    return file;
  })().finally(() => {
    fetching = null;
  });
  return fetching;
}

// one website

/** What reaches outside, so the tests can bring their own. */
export const outside = {
  map: async () => openMap(await mapFile()),
  suggest: (country: string, lang?: string) => makeSuggester(engineFetcher, { delayMs: 120, country, lang }),
  searches: searchesOf,
};
const DAMAGED = /map/i;
export async function theMap(): Promise<ReturnType<typeof openMap>> {
  try {
    return await outside.map();
  } catch (e) {
    // A file that can't be read is fetched again next time. The owner's own map is left alone.
    if (DAMAGED.test((e as Error).message) && !process.env.RANKTAPE_MAP) rmSync(mapAt(), { force: true });
    throw e;
  }
}

/**
 * What the site sells, the main thing first: what its AI wrote down, else what the last test read on its
 * pages.
 */
export async function thingsOf(site: Site): Promise<string[]> {
  const [profile, latest] = await Promise.all([getProfile(site.id), latestTest(site.id)]);
  const all = [
    ...(profile?.areas.map((a) => a.name) ?? []),
    latest?.report.context?.category ?? '',
    ...(latest?.report.keywords?.seeds?.slice(0, 2) ?? []),
  ];
  return [...new Set(all.map((x) => x.trim().toLowerCase()).filter((x) => x.length > 1))].slice(0, 8);
}

/** Customers with a page of their own here, and what those pages brought in 28 days. Sales first, then visits. */
export async function buyersOf(site: Site): Promise<{ buyers: Buyer[]; has: string[]; pages: string[] }> {
  const [signals, kept] = await Promise.all([
    ours.signals(site),
    library.read<Array<{ page: string }>>(site.id, 'index', []),
  ]);
  const by = new Map<string, Buyer>();
  for (const s of signals ?? []) {
    const who = customerIn(s.page);
    if (!who) continue;
    const b = by.get(who) ?? { who, sales: 0, visits: 0 };
    b.sales += s.sales;
    b.visits += s.fromSearch + s.fromAi;
    by.set(who, b);
  }
  const pages = [...new Set([...(signals ?? []).map((s) => s.page), ...kept.map((p) => p.page)])];
  const has = [...new Set([...by.keys(), ...pages.flatMap((p) => customerIn(p) ?? [])])];
  return {
    buyers: [...by.values()]
      .filter((b) => b.sales > 0 || b.visits > 0)
      .sort((a, b) => b.sales - a.sales || b.visits - a.visits)
      .slice(0, 5),
    has,
    pages,
  };
}

/** The words of an address: "/blog/crm-for-dog-trainers" is a page for "crm for dog trainers". */
const wordsIn = (page: string): string =>
  page
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/\.\w{2,5}$/, '')
    .split('/')
    .filter(Boolean)
    .at(-1)
    ?.replace(/[-_+]/g, ' ') ?? '';

/** Is that page made for it? "/blog/crm-for-dog-trainers-guide" is. */
const isFor = (page: string, key: string): boolean => {
  const words = pageKey(wordsIn(page));
  return key.split(' ').every((w) => words.includes(w));
};

/** Shown fewer times than this in 90 days, a search says nothing yet. */
const SEEN = 5;
/** Above this place it is theirs already. */
const HOLDS = 4;
/** The searches looked at, those shown most. The rest are shown a few times. */
const LOOKED = 3000;

interface Seen {
  search: string;
  key: string;
  shown: NonNullable<Spot['shown']>;
}
/**
 * The site's own searches, one for each page it would take: "crm dog trainer" and "crm for dog trainers" are
 * one.
 */
export function seenOf(rows: NonNullable<Awaited<ReturnType<typeof searchesOf>>>): Map<string, Seen> {
  const out = new Map<string, Seen & { most: number }>();
  for (const { page: address, ...r } of rows.slice(0, LOOKED)) {
    if (r.mine) continue;
    const page = address.replace(/^(?:https?:\/\/)?[^/]+(?=\/)/, '');
    const words = pageKey(r.q);
    if (words.length < 2) continue;
    const key = words.join(' ');
    const had = out.get(key);
    if (!had) {
      out.set(key, { search: r.q, key, most: r.shown, shown: { times: r.shown, place: r.place, page } });
      continue;
    }
    const times = had.shown.times + r.shown;
    had.shown = { times, place: (had.shown.place * had.shown.times + r.place * r.shown) / times, page: had.shown.page };
  }
  return out;
}

const working = new Map<string, Promise<void>>();
/**
 * Sites read at once: each asks Google's box thirty times, one after the other. More than this wait their
 * turn on the screen.
 */
const AT_ONCE = 3;

async function work(site: Site, thing: string, main: boolean): Promise<void> {
  const kept: Kept = { v: 2, map: LATEST_MAP.file, spots: null, why: '', at: Date.now() };
  let map: ReturnType<typeof openMap> | null = null;
  try {
    const [{ buyers, has, pages }, rows, { country }] = await Promise.all([
      buyersOf(site),
      outside.searches(site).catch(orElse(null, '[spots] the site’s own searches', site.domain)),
      marketOf(site),
    ]);
    map = await theMap();
    const m = map;
    const typed = await askTyped(thing, outside.suggest(country));
    const seen = seenOf(rows ?? []);
    const made = new Set(pages.map((p) => pageKey(wordsIn(p)).join(' ')).filter(Boolean));
    const pay = new Set(
      buyers
        .filter((b) => b.sales > 0)
        .map((b) => customerKey(rootsOf(b.who)))
        .filter(Boolean),
    );
    const told = (g: Gap): Spot => {
      const shown = seen.get(pageKey(g.search).join(' '))?.shown;
      const who = customerKey(rootsOf(/ for (.+)$/.exec(g.search)?.[1] ?? ''));
      return { ...g, ...(shown && { shown: round(shown) }), ...(pay.has(who) && { paid: true as const }) };
    };
    // A page for dentists is a page for the main thing. For another thing they sell, dentists who paid are
    // the first to ask.
    const g: Gaps | null =
      typed &&
      gapsOf(
        m,
        typed.filter((t) => !made.has(pageKey(t.search).join(' '))),
        { has: main ? has : [], fold: true },
      );
    const near: Spot[] = [];
    let looked = 0;
    for (const s of seen.values()) {
      if (s.shown.times < SEEN || s.shown.place < HOLDS || made.has(s.key) || isFor(s.shown.page, s.key)) continue;
      // Each look reads the disk for a moment: others are let in between.
      if (++looked % 200 === 0) await new Promise((r) => setImmediate(r));
      const sites = websitesWith(m, s.search);
      if (sites !== null && sites < 10) near.push(told({ search: s.search, often: null, sites }));
    }
    near.sort((a, b) => b.shown!.times - a.shown!.times);
    if (!typed && !near.length) kept.why = 'Google’s box doesn’t answer right now. Try again in a few minutes.';
    else if (typed && !typed.length && !near.length)
      kept.why = `Google names nothing after “${thing}”. Say it as a customer would type it.`;
    else {
      const shownNear = new Set(near.slice(0, NEAR).map((s) => pageKey(s.search).join(' ')));
      const open = (g?.open ?? []).map(told).filter((s) => !shownNear.has(pageKey(s.search).join(' ')));
      kept.spots = {
        thing,
        at: Date.now(),
        near: near.slice(0, NEAR),
        open: [...open.filter((s) => s.paid), ...open.filter((s) => !s.paid)].slice(0, OPEN),
        crowded: [...(g?.crowded ?? [])]
          .sort((a, b) => b.often! - a.often! || b.sites! - a.sites!)
          .slice(0, 3)
          .map(told),
        buyers,
        crawl: m.crawl,
        read: m.read,
      };
    }
  } catch (e) {
    tell('[spots] reading the map', site.domain, e);
    kept.why = 'The map couldn’t be opened just now. Try again in a minute.';
  } finally {
    map?.close();
  }
  await library.write(site.id, 'spots', kept);
  publish(site.id, 'grow', { type: 'spots' });
}
const round = (s: NonNullable<Spot['shown']>) => ({ ...s, place: Math.round(s.place * 10) / 10 });

/**
 * The spots as they are kept. `start`: whoever may change things here also starts the reading when it is
 * missing, a month old, from an older map, or about something else.
 */
export async function spotsView(
  site: Site,
  opts: { thing?: string; start?: boolean; wait?: boolean } = {},
  now = Date.now(),
): Promise<SpotsView> {
  const [kept, things] = await Promise.all([library.read<Kept | null>(site.id, 'spots', null), thingsOf(site)]);
  const asked = opts.thing?.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 60);
  const had = kept?.v === 2 ? kept : null;
  const thing = asked || had?.spots?.thing || things[0] || '';
  const stale =
    !had ||
    (Boolean(asked) && asked !== had.spots?.thing) ||
    (!had.spots && now - had.at > 60_000) ||
    now - had.at > MONTH ||
    had.map !== LATEST_MAP.file;
  if (opts.start && thing && stale && !working.has(site.id) && working.size < AT_ONCE) {
    working.set(
      site.id,
      work(site, thing, thing === things[0])
        .catch((e) => tell('[spots] keeping what was found', site.domain, e))
        .finally(() => working.delete(site.id)),
    );
  }
  if (opts.wait && working.has(site.id)) {
    await working.get(site.id);
    return spotsView(site, {}, now);
  }
  return {
    on: mapThere() || Boolean(LATEST_MAP.sha256),
    busy: working.has(site.id),
    why: had?.why ?? '',
    things,
    spots: had?.spots ?? null,
  };
}

/**
 * Keywords somebody has already, an AI's above all: does anybody type them, and how many websites have made
 * the page?
 */
export async function checkKeywords(site: Site, keywords: string[]): Promise<Gaps | null> {
  const { country } = await marketOf(site);
  const typed = await checkTyped(keywords, outside.suggest(country));
  if (!typed) return null;
  const map = await theMap();
  try {
    return gapsOf(map, typed);
  } finally {
    map.close();
  }
}
