import { pageHides, pool, readSitemaps, parseRobots, standsByItself, type Fetcher } from '@ranktape/engine';
import { db, getSite, type Site } from '../db/app';
import { busy } from '../lib/load';
import * as indexnow from '../growth/indexnow';
import { googleSitemapInfo, inspectUrl, gscState, submitSitemap, type GoogleSitemap } from '../gsc/gsc';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { engineFetcher } from './fetcher';
import { orElse } from '../lib/fellback';

export type PageState = 'waiting' | 'ok' | 'broken' | 'moved' | 'hidden';
export type GoogleState = 'unknown' | 'listed' | 'not-listed';

export interface SitemapPage {
  path: string;
  state: PageState;
  code: number;
  google: GoogleState;
  why?: string;
  /** when it first appeared in the list; absent for pages already there at the first check */
  since?: number;
}

export interface SitemapCheck {
  state: 'running' | 'done' | 'failed';
  error?: string;
  startedAt: number;
  finishedAt: number | null;
  found: boolean;
  sources: string[];
  problems: string[];
  /** in the sitemap, more than we open in one go */
  total: number;
  checked: number;
  pages: SitemapPage[];
  /** pages real visitors opened, that the sitemap doesn't mention */
  missing: string[];
  robotsPoints: boolean;
  /** when the list was last read again and compared with these pages (it changes nothing when it is the same) */
  comparedAt?: number;
  /** pages that left the list in the last week, and when */
  gone?: Array<{ path: string; at: number }>;
  /** the last look never got in: when, and why. The pages here, if any, are from the look before it. */
  shut?: { at: number; why: string };
  bing: { ready: boolean; told: number; waiting: number };
  google: {
    connected: boolean;
    canSubmit: boolean;
    property: string | null;
    sitemap: GoogleSitemap | null;
    inspected: number;
    listed: number;
    consoleUrl: string | null;
  };
}

const MAX_PAGES = 600;
const MAX_INSPECT = 150;
/** The list is read again at most this often for a site, when somebody looks at it. */
const LIST_FRESH_MS = 10 * 60_000;
/** Without anybody looking: every few hours. A site that was shut is tried again sooner. */
const LIST_WATCH_MS = 6 * 3_600_000;
const SHUT_WATCH_MS = 3_600_000;
/** A list that did not change is still opened in full once a day: a page can break without leaving the list. */
export const FULL_EVERY_MS = 24 * 3_600_000;
/** How long a page counts as new, and a page that left the list is still named. */
export const NEW_MS = 7 * 86_400_000;

const running = new Map<string, SitemapCheck>();
const comparing = new Set<string>();

/** What happens once a full check is saved, kept here so nothing imports in a circle. */
type AfterCheck = (site: Site, check: SitemapCheck, fetcher: Fetcher) => void | Promise<void>;
const afterCheck: AfterCheck[] = [];
export const onSitemapChecked = (fn: AfterCheck): void => void afterCheck.push(fn);

const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    const p = x.pathname.length > 1 ? x.pathname.replace(/\/$/, '') : x.pathname;
    return `${p}${x.search}`;
  } catch {
    return u;
  }
};

async function saved(siteId: string): Promise<SitemapCheck | null> {
  const row = await db.get<{ result: string }>('SELECT result FROM grow_sitemap WHERE site_id = ?', siteId);
  return row ? (JSON.parse(row.result) as SitemapCheck) : null;
}

export async function sitemapStatus(site: Site): Promise<SitemapCheck | null> {
  return running.get(site.id) ?? (await saved(site.id));
}

async function bingState(site: Site): Promise<SitemapCheck['bing']> {
  const s = await indexnow.status(site);
  return { ready: Boolean(s.verified), told: s.knownPages - s.pending, waiting: s.pending };
}

export async function openPage(url: string, fetcher: Fetcher): Promise<Pick<SitemapPage, 'state' | 'code' | 'why'>> {
  const res = await fetcher(url, { timeoutMs: 12_000, maxBytes: 400_000 });
  if (res.status === 0) return { state: 'broken', code: 0, why: res.error ?? 'No answer' };
  if (res.status >= 400) return { state: 'broken', code: res.status, why: `Answers ${res.status}` };
  if (pathOf(res.url) !== pathOf(url)) return { state: 'moved', code: res.status, why: `Moved to ${pathOf(res.url)}` };
  if (pageHides(res.text, res.headers)) return { state: 'hidden', code: res.status, why: 'Says "don\'t list me"' };
  return { state: 'ok', code: res.status };
}

/** Start a check, or return the one already running. */
export async function startSitemapCheck(site: Site, fetcher: Fetcher = engineFetcher): Promise<SitemapCheck> {
  const already = running.get(site.id);
  if (already) return already;
  const now = Date.now();
  const check: SitemapCheck = {
    state: 'running',
    startedAt: now,
    finishedAt: null,
    found: false,
    sources: [],
    problems: [],
    total: 0,
    checked: 0,
    pages: [],
    missing: [],
    robotsPoints: false,
    bing: await bingState(site),
    google: {
      connected: false,
      canSubmit: false,
      property: null,
      sitemap: null,
      inspected: 0,
      listed: 0,
      consoleUrl: null,
    },
  };
  running.set(site.id, check);
  publish(site.id, 'grow', { type: 'sitemap', state: 'running' });
  const before = await saved(site.id).catch(orElse(null, '[sitemap] the last check', site.domain));
  void run(site, check, fetcher, before)
    .catch((e) => {
      check.state = 'failed';
      check.error = (e as Error).message;
    })
    .finally(async () => {
      check.finishedAt = Date.now();
      if (check.state === 'running') check.state = 'done';
      else console.error('[sitemap] the check stopped', site.domain, check.error);
      // Nothing was read, so nothing changed: a site that is down for a minute has not lost its sitemap or
      // its pages.
      const missed = Boolean(check.shut) || check.state === 'failed';
      const kept: SitemapCheck =
        missed && before?.found
          ? { ...before, comparedAt: check.finishedAt, ...(check.shut ? { shut: check.shut } : {}) }
          : check;
      try {
        await db.run(
          'INSERT INTO grow_sitemap (site_id, result, finished_at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET result = excluded.result, finished_at = excluded.finished_at',
          site.id,
          JSON.stringify(kept),
          kept.finishedAt,
        );
      } catch (e) {
        console.error('[sitemap] could not save the check', e instanceof Error ? e.message : e);
      } finally {
        running.delete(site.id);
        publish(site.id, 'grow', { type: 'sitemap', state: kept.state });
      }
      if (missed) return;
      for (const fn of afterCheck) {
        try {
          await fn(site, check, fetcher);
        } catch (e) {
          console.error('[sitemap] after the check', site.domain, (e as Error).message);
        }
      }
    });
  return check;
}

type Said = { status: number; error?: string };
/**
 * No connection, a server that is down, or a firewall: what is behind it is not known, not even that it is
 * missing.
 */
const noAnswer = (r: Said) => r.status === 0 || r.status === 403 || r.status === 429 || r.status >= 500;
const whyShut = (r: Said) => (r.status === 0 ? r.error || 'It did not answer' : `It answered ${r.status}`);

/**
 * The site's own list of pages, read from robots.txt and the usual places. `shut`: why nobody could look,
 * when nobody could.
 */
async function readList(site: Site, fetcher: Fetcher) {
  const origin = new URL(siteBase(site)).origin;
  const said = new Map<string, Said>();
  const noted: Fetcher = async (url, o) => {
    const r = await fetcher(url, o);
    said.set(url, r);
    return r;
  };
  const robotsRes = await noted(`${origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 500_000 });
  const robots =
    robotsRes.status === 200 && !/<html/i.test(robotsRes.text.slice(0, 500)) ? parseRobots(robotsRes.text) : null;
  const map = await readSitemaps(origin, robots, noted);
  let shut: string | null = null;
  if (!map.found) {
    const named = (robots?.sitemaps ?? []).map((u) => said.get(u)).find((r) => r && noAnswer(r));
    if (named) shut = whyShut(named);
    else if ([...said.values()].every(noAnswer)) {
      // Some hosts answer 403 for a file that isn't there. The first page tells the two apart.
      const home = await fetcher(`${origin}/`, { timeoutMs: 12_000, maxBytes: 100_000 });
      if (noAnswer(home)) shut = whyShut(home);
    }
  }
  return { origin, robots, map, shut };
}

async function run(
  site: Site,
  check: SitemapCheck,
  fetcher: Fetcher,
  before: SitemapCheck | null = null,
): Promise<void> {
  const { origin, robots, map, shut } = await readList(site, fetcher);
  if (shut !== null) {
    check.shut = { at: Date.now(), why: shut };
    return;
  }
  check.robotsPoints = Boolean(robots?.sitemaps.length);
  check.found = map.found;
  check.sources = map.sources;
  check.problems = map.errors;
  check.total = map.urls.length;

  // The wall fills in as each page answers. A page keeps the day it first appeared in the list; a page that
  // left it is named for a week. Only compared with a list that was read: a first check has nothing new.
  const urls = map.urls.slice(0, MAX_PAGES);
  const start = check.startedAt;
  const had = before?.found ? new Map(before.pages.map((p) => [p.path, p])) : null;
  check.pages = urls.map((u) => {
    const path = pathOf(u);
    const was = had?.get(path);
    const since = had ? (was ? was.since : start) : undefined;
    return {
      path,
      state: 'waiting',
      code: 0,
      google: 'unknown',
      ...(since && start - since < NEW_MS ? { since } : {}),
    };
  });
  if (had && map.found) {
    const now = new Set(check.pages.map((p) => p.path));
    const left = [...had.keys()].filter((p) => !now.has(p)).map((path) => ({ path, at: start }));
    check.gone = [
      ...left,
      ...(before?.gone ?? []).filter(
        (g) => !now.has(g.path) && !left.some((l) => l.path === g.path) && start - g.at < NEW_MS,
      ),
    ].slice(0, 50);
  }
  const open = async (url: string, i: number) => {
    Object.assign(check.pages[i]!, await openPage(url, fetcher));
    check.checked++;
  };
  // Its list can be served while nothing behind it answers. Then the site is down, its pages aren't broken
  // one by one: three of them and the first page tell, and nobody knocks on the other hundreds.
  await pool(urls.slice(0, 3), 3, open);
  if (urls.length && check.pages.slice(0, 3).every((p) => noAnswer({ status: p.code }))) {
    const home = await fetcher(`${origin}/`, { timeoutMs: 12_000, maxBytes: 100_000 });
    if (noAnswer(home)) {
      Object.assign(check, {
        found: false,
        sources: [],
        total: 0,
        checked: 0,
        pages: [],
        shut: { at: Date.now(), why: whyShut(home) },
      });
      return;
    }
  }
  await pool(urls.slice(3), 8, (url, i) => open(url, i + 3));

  // Pages real people opened, that the sitemap doesn't list.
  const inMap = new Set(map.urls.map((u) => pathOf(u)));
  const seen = await db.all<{ path: string }>(
    'SELECT path FROM site_urls WHERE site_id = ? ORDER BY first_seen DESC LIMIT 2000',
    site.id,
  );
  // Account, cart and checkout pages belong out of search, so they're not "missing".
  const PRIVATE =
    /^\/(checkout|cart|signup|sign-up|register|login|log-in|signin|sign-in|account|admin|dashboard|app|settings|api|auth|logout|reset|verify|thank|thanks|success|order|orders|billing)(\/|$|\?)/i;
  // Somebody opened them once; that doesn't make them pages. Each is opened again, and only one that stands
  // there by itself is missing: not a "not found", not an address that forwards, not a second way in.
  const unlisted = map.found
    ? seen
        .map((r) => r.path)
        .filter((p) => !inMap.has(p) && !PRIVATE.test(p))
        .slice(0, 120)
    : [];
  const stands = new Set<string>();
  await pool(unlisted, 8, async (p) => {
    const url = `${origin}${encodeURI(p)}`;
    if (standsByItself(await fetcher(url, { timeoutMs: 12_000, maxBytes: 400_000 }), url)) stands.add(p);
  });
  check.missing = unlisted.filter((p) => stands.has(p)).slice(0, 50);
  check.bing = await bingState(site);

  // What Google says, if we're allowed to ask.
  const gsc = await gscState(site);
  check.google.connected = gsc.connected;
  check.google.canSubmit = gsc.canSubmit;
  check.google.property = gsc.property;
  check.google.consoleUrl = gsc.property
    ? `https://search.google.com/search-console/sitemaps?resource_id=${encodeURIComponent(gsc.property)}`
    : 'https://search.google.com/search-console';
  if (gsc.connected && gsc.property) {
    check.google.sitemap = await googleSitemapInfo(site, map.sources[0] ?? `${origin}/sitemap.xml`).catch(
      orElse(null, "[sitemap] Google's word on the sitemap", site.domain),
    );
    const toAsk = urls
      .map((u, i) => ({ u, i }))
      .filter(({ i }) => check.pages[i]!.state === 'ok')
      .slice(0, MAX_INSPECT);
    await pool(toAsk, 5, async ({ u, i }) => {
      const verdict = await inspectUrl(site, u).catch(
        orElse(null, "[sitemap] Google's answer for a page", site.domain),
      );
      if (verdict === null) return;
      check.pages[i]!.google = verdict.indexed ? 'listed' : 'not-listed';
      if (!verdict.indexed) check.pages[i]!.why = verdict.state;
      check.google.inspected++;
      if (verdict.indexed) check.google.listed++;
    });
  }
}

/**
 * Keeps the check up to date by itself. The list (robots.txt and one or two small files) is read again and
 * compared with the pages of the last check: a page added or removed, or a check over a day old, starts a
 * full check; the same list only notes when it was compared. A list that can't be read now changes nothing:
 * the daily full check says so. Never for a site that was never checked (its first look does that), never two
 * at a time.
 */
export async function freshenSitemap(
  site: Site,
  opts: { fetcher?: Fetcher; now?: number; gapMs?: number } = {},
): Promise<'started' | 'same' | 'skipped'> {
  const now = opts.now ?? Date.now();
  if (site.domain.endsWith('.local') || running.has(site.id) || comparing.has(site.id)) return 'skipped';
  comparing.add(site.id);
  try {
    const last = await saved(site.id);
    const gap = Math.min(opts.gapMs ?? LIST_FRESH_MS, last?.shut ? SHUT_WATCH_MS : Infinity);
    if (!last || now - Math.max(last.comparedAt ?? 0, last.finishedAt ?? 0) < gap) return 'skipped';
    const fetcher = opts.fetcher ?? engineFetcher;
    if (last.shut || now - (last.finishedAt ?? 0) >= FULL_EVERY_MS) {
      await startSitemapCheck(site, fetcher);
      return 'started';
    }
    const { map } = await readList(site, fetcher);
    if (map.found) {
      const listed = new Set(map.urls.slice(0, MAX_PAGES).map(pathOf));
      const had = new Set(last.pages.map((p) => p.path));
      if (
        !last.found ||
        map.urls.length !== last.total ||
        listed.size !== had.size ||
        [...listed].some((p) => !had.has(p))
      ) {
        if (running.has(site.id)) return 'skipped';
        await startSitemapCheck(site, fetcher);
        return 'started';
      }
    }
    // Only when that check is still the newest: a check that ended meanwhile is never written over.
    await db.run(
      'UPDATE grow_sitemap SET result = ? WHERE site_id = ? AND finished_at = ?',
      JSON.stringify({ ...last, comparedAt: now }),
      site.id,
      last.finishedAt,
    );
    return 'same';
  } finally {
    comparing.delete(site.id);
  }
}

/** Every hour: the lists of a few sites not compared for a while, oldest first. */
async function watchSitemaps(now = Date.now(), most = 12, fetcher?: Fetcher): Promise<number> {
  const rows = await db.all<{ site_id: string; at: number }>(
    'SELECT site_id, finished_at AS at FROM grow_sitemap ORDER BY finished_at ASC',
  );
  let n = 0;
  for (const r of rows) {
    if (n >= most || busy()) break;
    const site = getSite(r.site_id);
    if (!site) continue;
    const done = await freshenSitemap(site, { now, gapMs: LIST_WATCH_MS, ...(fetcher ? { fetcher } : {}) }).catch(
      orElse('skipped' as const, '[sitemap] the daily look', site.domain),
    );
    if (done !== 'skipped') n++;
  }
  return n;
}

export function startSitemapWatch(): () => void {
  let going = false;
  const t = setInterval(() => {
    if (going || busy()) return;
    going = true;
    void watchSitemaps()
      .catch((e) => console.error('[sitemap] watch', (e as Error).message))
      .finally(() => {
        going = false;
      });
  }, 3_600_000);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}

/** Tell Bing about every working page. IndexNow is free and made for exactly this. */
export async function tellBing(site: Site): Promise<{ added: number }> {
  const check = await sitemapStatus(site);
  const paths = (check?.pages ?? []).filter((p) => p.state === 'ok').map((p) => p.path);
  const now = Date.now();
  await db.insertMany(
    'site_urls',
    ['site_id', 'path', 'first_seen'],
    paths.map((p) => [site.id, p, now]),
    '(site_id, path) DO NOTHING',
  );
  await indexnow.resubmitAll(site);
  return { added: paths.length };
}

/**
 * Submit the sitemap through Search Console. This is the supported way to tell Google, unlike the Indexing
 * API, which is only for job and livestream pages.
 */
export async function tellGoogle(site: Site): Promise<GoogleSitemap | null> {
  const check = await sitemapStatus(site);
  const url = check?.sources[0];
  if (!url) throw new Error('There is no sitemap to submit yet.');
  await submitSitemap(site, url);
  const info = await googleSitemapInfo(site, url).catch(
    orElse(null, "[sitemap] Google's word on the sitemap", site.domain),
  );
  if (check && !running.has(site.id)) {
    check.google.sitemap = info;
    await db.run('UPDATE grow_sitemap SET result = ? WHERE site_id = ?', JSON.stringify(check), site.id);
  }
  return info;
}
