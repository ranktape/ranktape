import { allowed, hidesFromGoogle, parseRobots, type Fetcher, type Robots } from '@ranktape/engine';
import { normalizeHost } from '@ranktape/shared';
import { db, getSite, ownHostnames, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { eachAtOnce } from '../lib/each';
import { busy } from '../lib/load';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { ROBOT_NAMES } from '../growth/safe-fetch';
import { engineFetcher } from './fetcher';
import { sitemapStatus } from './sitemap';
import { orElse } from '../lib/fellback';

export type PageState = 'ok' | 'moved' | 'gone' | 'home' | 'hidden' | 'copy' | 'blocked';
type RiskKind = Exclude<PageState, 'ok' | 'moved'>;

interface Row {
  site_id: string;
  path: string;
  state: PageState;
  detail: string;
  visits: number;
  ok_at: number | null;
  bad_since: number | null;
  dismissed_at: number | null;
  checked_at: number;
}

const MAX_PAGES = 40;
/** how many pages from the site's own sitemap are watched besides the visited ones */
const LISTED = 20;
const GAP_MS = 60 * 60_000;
const WEEK = 7 * 86_400_000;
const RISKY = new Set<PageState>(['gone', 'home', 'hidden', 'copy', 'blocked']);
/** Pages that are meant to stay out of search, or that aren't pages. */
const SKIP =
  /^\/(admin|dashboard|account|my-account|login|log-in|logout|signin|sign-in|signup|sign-up|register|auth|cart|checkout|order|orders|wp-admin|wp-login|api|app|settings|billing|search|preview|draft|thank|thanks|thank-you|success|confirm|verify|reset|unsubscribe)(\/|$|\.)|\.(json|xml|txt|js|css|png|jpe?g|gif|svg|webp|ico|pdf|zip|mp4|woff2?)$/i;
/** Other names for the home page: these go to "/" on any healthy site. */
const HOME_ALIAS = /^\/((index|home|default)(\.[a-z0-9]{2,5})?|[a-z]{2}([-_][a-z]{2,4})?)$/i;
/** Arriving from one of these means anyone can open the page. */
const PUBLIC_CHANNELS = ['organic_search', 'ai_search', 'paid_search', 'organic_social', 'paid_social'];
/** Where a site sends people when a page doesn't exist. */
const NOT_FOUND = /(^|\/)(404|not-?found|page-not-found|error)(\.html?)?$/i;

/** One address the way the tag stores it: decoded, no trailing slash, compared without caring about capitals. */
function norm(pathname: string): string {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {}
  if (p.length > 1 && p.endsWith('/')) p = p.replace(/\/+$/, '') || '/';
  return p.toLowerCase();
}

interface VisitedPage {
  path: string;
  /** people who opened it in the last 30 days */
  visits: number;
  /** of those, how many arrived on it from a search engine, an AI or a social network */
  landed?: number;
}

/** The pages real visitors opened most in the last 30 days, on the site's own address. */
async function visitedPages(site: Site, limit = MAX_PAGES): Promise<VisitedPage[]> {
  const rows = await query<{ path: string; n: number; landed: number }>(
    `SELECT path, uniq(session_id) AS n, uniqIf(session_id, entry_path = path AND channel IN ({pub:Array(String)})) AS landed FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'pageview' AND hostname IN {hosts:Array(String)} AND ts > now() - INTERVAL 30 DAY
     GROUP BY path ORDER BY n DESC LIMIT {limit:UInt32}`,
    { site: site.id, hosts: ownHostnames(site), pub: PUBLIC_CHANNELS, limit: limit * 2 },
  ).catch(orElse([], '[guard] the most visited pages', site.domain));
  return rows
    .filter((r) => r.path && r.path.startsWith('/') && r.path.length <= 300 && !SKIP.test(r.path))
    .slice(0, limit)
    .map((r) => ({ path: r.path, visits: Number(r.n), landed: Number(r.landed) }));
}

/**
 * Pages the site lists in its own sitemap, that opened when we last read it. Nothing is fetched here: the
 * sitemap check already did. The shortest addresses first: they are the main pages.
 */
async function listedPages(site: Site, limit = LISTED): Promise<string[]> {
  const map = await sitemapStatus(site).catch(orElse(null, '[guard] the sitemap check', site.domain));
  if (!map || map.state !== 'done') return [];
  const out: string[] = [];
  for (const p of map.pages) {
    if (p.state !== 'ok' || p.path.includes('?')) continue;
    let path = p.path;
    try {
      path = decodeURIComponent(path);
    } catch {
      continue;
    }
    if (path.startsWith('/') && path.length <= 300 && !SKIP.test(path)) out.push(path);
  }
  const depth = (x: string) => x.split('/').length;
  return out.sort((a, b) => depth(a) - depth(b)).slice(0, limit);
}

// reading one page

/** The name="value" pairs of one tag, read letter by letter (a tag is text from somebody else's website). */
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = tag.length;
  let i = 1;
  while (i < n && tag.charCodeAt(i) > 32 && tag[i] !== '>' && tag[i] !== '/') i++;
  while (i < n) {
    while (i < n && (tag.charCodeAt(i) <= 32 || tag[i] === '/')) i++;
    if (i >= n || tag[i] === '>') break;
    let from = i;
    while (i < n && tag.charCodeAt(i) > 32 && tag[i] !== '=' && tag[i] !== '>' && tag[i] !== '/') i++;
    const name = tag.slice(from, i).toLowerCase();
    while (i < n && tag.charCodeAt(i) <= 32) i++;
    let value = '';
    if (tag[i] === '=') {
      i++;
      while (i < n && tag.charCodeAt(i) <= 32) i++;
      const quote = tag[i];
      if (quote === '"' || quote === "'") {
        const end = tag.indexOf(quote, i + 1);
        value = tag.slice(i + 1, end < 0 ? n : end);
        i = end < 0 ? n : end + 1;
      } else {
        from = i;
        while (i < n && tag.charCodeAt(i) > 32 && tag[i] !== '>') i++;
        value = tag.slice(from, i);
      }
    } else if (!name) i++;
    if (name && !(name in out)) out[name] = value;
  }
  return out;
}

/**
 * The two tags that decide whether a page may be listed: what it tells robots, and which address it calls the
 * real one. Read straight from the text, without building the page: a few hundred small steps however large
 * the page is.
 */
export function listingTags(html: string): { robots: string[]; canonical: string } {
  const robots: string[] = [];
  let canonical = '';
  const open = /<(meta|link)(?=[\s/>])/gi;
  let seen = 0;
  for (let m = open.exec(html); m && seen < 600; m = open.exec(html)) {
    seen++;
    const piece = html.slice(m.index, m.index + 1200);
    const end = piece.indexOf('>');
    if (end < 0) continue;
    const a = attrsOf(piece.slice(0, end + 1));
    if (m[1]!.toLowerCase() === 'meta') {
      const name = (a.name ?? '').trim().toLowerCase();
      if ((name === 'robots' || name === 'googlebot') && a.content) robots.push(a.content);
    } else if (!canonical && (a.rel ?? '').trim().toLowerCase() === 'canonical' && a.href) canonical = a.href.trim();
  }
  return { robots, canonical };
}

export interface PageAnswer {
  state: PageState;
  /** the answer we got: "404", the new address, or the words that hide it */
  detail: string;
}

/**
 * Open one page the way a visitor's browser would, following where it sends us, and say what it is now.
 * `null` means we couldn't tell (a wall, a busy server, no answer), so nothing changes: crying wolf would
 * teach people to ignore this.
 */
export async function checkPage(
  base: string,
  path: string,
  opts: { fetcher?: Fetcher; robots?: Robots | null } = {},
): Promise<PageAnswer | null> {
  const fetcher = opts.fetcher ?? engineFetcher;
  const home = new URL(base);
  // The address is set as a path, never joined as text: "//elsewhere.com/x" stays a path on this site.
  const url = new URL(base);
  url.pathname = path;
  if (opts.robots) {
    if (!allowed(opts.robots, ROBOT_NAMES, url.pathname))
      return allowed(opts.robots, 'Googlebot', url.pathname) ? null : { state: 'blocked', detail: 'robots.txt' };
    if (!allowed(opts.robots, 'Googlebot', url.pathname)) return { state: 'blocked', detail: 'robots.txt' };
  }
  const res = await fetcher(url.toString(), { timeoutMs: 8000, maxBytes: 300_000 });
  const s = res.status;
  if (s === 404 || s === 410) return { state: 'gone', detail: String(s) };
  if (s < 200 || s >= 300) return null;
  let final: URL;
  try {
    final = new URL(res.url);
  } catch {
    return null;
  }
  if (normalizeHost(final.hostname) !== normalizeHost(home.hostname)) return { state: 'moved', detail: final.hostname };
  if (norm(final.pathname) !== norm(url.pathname)) {
    // "/index.html" or "/en" going to "/" is the home page under another name, not a page that was removed.
    if (norm(final.pathname) === '/') return { state: HOME_ALIAS.test(path) ? 'moved' : 'home', detail: '/' };
    if (NOT_FOUND.test(norm(final.pathname))) return { state: 'gone', detail: norm(final.pathname) };
    return { state: 'moved', detail: norm(final.pathname) };
  }
  if (hidesFromGoogle(res.headers.get('x-robots-tag') ?? '')) return { state: 'hidden', detail: 'noindex (header)' };
  if (!/html/i.test(res.headers.get('content-type') ?? 'text/html')) return { state: 'ok', detail: '' };
  const tags = listingTags(res.text);
  if (tags.robots.some(hidesFromGoogle)) return { state: 'hidden', detail: 'noindex' };
  if (tags.canonical && norm(url.pathname) !== '/') {
    try {
      const real = new URL(tags.canonical, final);
      if (normalizeHost(real.hostname) === normalizeHost(home.hostname) && norm(real.pathname) === '/')
        return { state: 'copy', detail: 'canonical' };
    } catch {}
  }
  return { state: 'ok', detail: '' };
}

// looking at a whole site

const running = new Map<string, Promise<number>>();
const lastRun = new Map<string, number>();

/** Looks nobody is waiting for take turns: three sites at a time, however many dashboards are opened at once. */
const AT_ONCE = 3;
let active = 0;
const line: Array<() => void> = [];
async function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= AT_ONCE) await new Promise<void>((go) => line.push(go));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    line.shift()?.();
  }
}

interface WatchOpts {
  fetcher?: Fetcher;
  /** somebody is waiting for the answer, so it doesn't queue behind the looks nobody is waiting for */
  waiting?: boolean;
  /** the pages to look at, instead of asking the visits (tests) */
  pages?: VisitedPage[];
  /** pages from the site's sitemap, instead of reading the saved check (tests) */
  listed?: string[];
  now?: number;
  /** stop opening new pages after this long; what wasn't opened stays as it was */
  budgetMs?: number;
}

/** Open the pages people visit and remember what each is now. Says how many just went wrong. */
export function watchPages(site: Site, opts: WatchOpts = {}): Promise<number> {
  const going = running.get(site.id);
  if (going) return going;
  // Tests never reach the real web: they hand in their own pages.
  if (site.domain.endsWith('.local') || (process.env.NODE_ENV === 'test' && !opts.fetcher)) return Promise.resolve(0);
  const run = (opts.waiting || opts.fetcher ? look(site, opts) : inTurn(() => look(site, opts))).finally(() =>
    running.delete(site.id),
  );
  running.set(site.id, run);
  return run;
}

async function look(site: Site, opts: WatchOpts): Promise<number> {
  const now = opts.now ?? Date.now();
  const started = Date.now();
  lastRun.set(site.id, started);
  if (lastRun.size > 50_000) lastRun.clear();
  const fetcher = opts.fetcher ?? engineFetcher;
  const before = new Map(
    (await db.all<Row>('SELECT * FROM page_watch WHERE site_id = ?', site.id)).map((r) => [r.path, r]),
  );
  const visited = opts.pages ?? (await visitedPages(site));
  const seen = new Map(visited.map((p) => [p.path, p]));
  const listed = opts.listed ?? (opts.pages ? [] : await listedPages(site));
  // The home page always; then what people visit; then what the site lists itself; then pages already in
  // trouble, so we see them come back.
  const list = ['/', ...visited.map((p) => p.path), ...listed];
  for (const r of before.values()) if (r.bad_since && list.length < MAX_PAGES + LISTED + 25) list.push(r.path);
  const paths = [...new Set(list)];

  const base = siteBase(site);
  // robots.txt once. No file means everything is open; a file we couldn't read means we don't know.
  let robots: Robots | null | undefined;
  const rb = await fetcher(`${new URL(base).origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 500_000 }).catch(
    orElse(null, '[guard] reading robots.txt', site.domain),
  );
  if (rb && rb.status >= 200 && rb.status < 300)
    robots = /<html|<!doctype/i.test(rb.text.slice(0, 500)) ? null : parseRobots(rb.text);
  else if (rb && rb.status >= 400 && rb.status < 500) robots = null;

  const rows: unknown[][] = [];
  let fresh = 0;
  let silent = 0;
  await eachAtOnce(
    paths,
    4,
    async (path) => {
      // A site that stopped answering is left alone; so is the rest once the time we were given is up.
      if (silent >= 6 || (opts.budgetMs && Date.now() - started > opts.budgetMs)) return;
      const was = before.get(path);
      if (robots === undefined && was?.state === 'blocked') return;
      const got = await checkPage(base, path, { fetcher, robots }).catch(
        orElse(null, '[guard] checking a page', site.domain),
      );
      if (!got) {
        silent++;
        return;
      }
      silent = 0;
      const visits = seen.get(path)?.visits ?? was?.visits ?? 0;
      const publicPage = (got.state === 'gone' || got.state === 'home') && (seen.get(path)?.landed ?? 0) >= 2;
      const counts = RISKY.has(got.state) && (Boolean(was?.bad_since) || Boolean(was?.ok_at) || publicPage);
      if (counts && !was?.bad_since) fresh++;
      rows.push([
        site.id,
        path,
        got.state,
        got.detail.slice(0, 300),
        visits,
        got.state === 'ok' ? now : (was?.ok_at ?? null),
        counts ? (was?.bad_since ?? now) : null,
        counts ? (was?.dismissed_at ?? null) : null,
        now,
      ]);
    },
    'guard',
  );
  if (rows.length) {
    await db.insertMany(
      'page_watch',
      ['site_id', 'path', 'state', 'detail', 'visits', 'ok_at', 'bad_since', 'dismissed_at', 'checked_at'],
      rows,
      '(site_id, path) DO UPDATE SET state = excluded.state, detail = excluded.detail, visits = excluded.visits, ok_at = excluded.ok_at, bad_since = excluded.bad_since, dismissed_at = excluded.dismissed_at, checked_at = excluded.checked_at',
    );
  }
  // Pages nobody has visited for two months are forgotten.
  await db.run('DELETE FROM page_watch WHERE site_id = ? AND checked_at < ?', site.id, now - 60 * 86_400_000);
  publish(site.id, 'grow', { type: 'risks', fresh });
  return fresh;
}

// what to tell the owner

const WORDS: Record<RiskKind, { one: string; many: (n: number) => string; why: string; fix: string }> = {
  gone: {
    one: '1 page is gone',
    many: (n) => `${n} pages are gone`,
    why: 'A page that answers "not found" is dropped by Google, and the visits it brought stop.',
    fix: 'Bring each page back, or send its address to the page that replaced it with a 301 redirect.',
  },
  home: {
    one: '1 page now sends people to your home page',
    many: (n) => `${n} pages now send people to your home page`,
    why: 'Google treats a redirect to the home page as a removed page, and stops showing it.',
    fix: 'Send each address to the page that replaced it (a 301 redirect), or bring the page back. Never to the home page.',
  },
  hidden: {
    one: '1 page now asks Google not to list it',
    many: (n) => `${n} pages now ask Google not to list them`,
    why: 'A "noindex" tag takes a page out of search within days, however good it is.',
    fix: 'Take "noindex" off these pages: the robots meta tag in the page, or the X-Robots-Tag header from the host. It is often left on from a preview build.',
  },
  copy: {
    one: '1 page now says your home page is the real one',
    many: (n) => `${n} pages now say your home page is the real one`,
    why: 'A canonical tag that points at the home page tells Google to show the home page instead, and drop the page itself.',
    fix: "Make the canonical tag on each page name that page's own address.",
  },
  blocked: {
    one: 'robots.txt now keeps Google out of 1 page',
    many: (n) => `robots.txt now keeps Google out of ${n} pages`,
    why: "Google can't read a page it is told to stay out of, so the page falls in search.",
    fix: 'Remove the Disallow line in robots.txt that covers these pages.',
  },
};

export interface RiskGroup {
  kind: RiskKind;
  /** "3 pages now send people to your home page" */
  title: string;
  /** why it matters, in one sentence */
  why: string;
  /** what to change, in one sentence */
  fix: string;
  /** most visited first; visits are people in the 30 days before we looked */
  pages: Array<{ path: string; visits: number; since: number }>;
}

export interface SearchRisks {
  /** when the pages were last opened; null before the first time */
  checked_at: number | null;
  /** we are opening them right now */
  checking: boolean;
  /** how many pages are being watched */
  watched: number;
  /** how many of them are in trouble */
  total: number;
  groups: RiskGroup[];
}

export async function searchRisks(site: Site): Promise<SearchRisks> {
  const rows = await db.all<Row>('SELECT * FROM page_watch WHERE site_id = ? ORDER BY visits DESC, path', site.id);
  const bad = rows.filter((r) => r.bad_since && !r.dismissed_at && RISKY.has(r.state));
  const by = new Map<RiskKind, Row[]>();
  for (const r of bad) by.set(r.state as RiskKind, [...(by.get(r.state as RiskKind) ?? []), r]);
  const groups = [...by.entries()]
    .map(([kind, list]): RiskGroup => {
      const w = WORDS[kind];
      const whole = kind === 'blocked' && list.some((r) => r.path === '/');
      return {
        kind,
        title: whole
          ? 'robots.txt now keeps Google out of your whole site'
          : kind === 'gone' && list.every((r) => r.visits > 0)
            ? list.length === 1
              ? '1 page people visit is gone'
              : `${list.length} pages people visit are gone`
            : list.length === 1
              ? w.one
              : w.many(list.length),
        why: w.why,
        fix: whole ? 'Remove the "Disallow: /" line from robots.txt. It is often left over from a test site.' : w.fix,
        pages: list.map((r) => ({ path: r.path, visits: Number(r.visits), since: Number(r.bad_since) })),
      };
    })
    .sort(
      (a, b) =>
        b.pages.reduce((n, p) => n + p.visits, 0) - a.pages.reduce((n, p) => n + p.visits, 0) ||
        b.pages.length - a.pages.length,
    );
  return {
    checked_at: rows.length ? Math.max(...rows.map((r) => Number(r.checked_at))) : null,
    checking: running.has(site.id),
    watched: rows.length,
    total: bad.length,
    groups,
  };
}

/** "I removed these on purpose": they stop being reported until they work again and break again. */
export async function dismissRisks(site: Site, paths?: string[], now = Date.now()): Promise<number> {
  if (paths && !paths.length) return 0;
  const r = paths
    ? await db.run(
        'UPDATE page_watch SET dismissed_at = ? WHERE site_id = ? AND bad_since IS NOT NULL AND dismissed_at IS NULL AND path = ANY(?::text[])',
        now,
        site.id,
        paths.slice(0, 200),
      )
    : await db.run(
        'UPDATE page_watch SET dismissed_at = ? WHERE site_id = ? AND bad_since IS NOT NULL AND dismissed_at IS NULL',
        now,
        site.id,
      );
  if (r.changes) publish(site.id, 'grow', { type: 'risks', fresh: 0 });
  return r.changes;
}

// when to look

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * How long to leave between looks that a new version sets off. An hour for a site that goes live a few times
 * a day. A site whose pages change all day long (a news front page) would be looked at every hour for
 * nothing, so after three such looks in a day the wait becomes six hours.
 */
const autoLooks = new Map<string, number[]>();
export function autoGap(siteId: string, now = Date.now()): number {
  const day = (autoLooks.get(siteId) ?? []).filter((t) => now - t < 86_400_000);
  if (day.length) autoLooks.set(siteId, day);
  else autoLooks.delete(siteId);
  return day.length >= 3 ? 6 * GAP_MS : GAP_MS;
}
export function noteAutoLook(siteId: string, now = Date.now()): void {
  if (autoLooks.size > 50_000) autoLooks.clear();
  autoLooks.set(siteId, [...(autoLooks.get(siteId) ?? []), now].slice(-8));
}

/**
 * Somebody opened the dashboard: if the pages haven't been looked at for a week (or ever), look now, in the
 * background. True when a look is going.
 */
export function watchIfStale(site: Site, checkedAt: number | null, gapMs = WEEK): boolean {
  if (running.has(site.id)) return true;
  if (process.env.NODE_ENV === 'test' || site.domain.endsWith('.local') || busy()) return false;
  if (Date.now() - Math.max(lastRun.get(site.id) ?? 0, checkedAt ?? 0) < gapMs) return false;
  // Marked now, not when its turn comes: opening the dashboard twice asks once.
  lastRun.set(site.id, Date.now());
  void watchPages(site).catch((e) => console.error('[guard]', site.domain, (e as Error).message));
  return true;
}

/**
 * Somebody is waiting for the answer (the owner pressed "Look again", or their AI just went live): look now,
 * unless we just did.
 */
export async function watchNow(site: Site, budgetMs = 20_000, minGapMs = 60_000): Promise<boolean> {
  if (!running.has(site.id) && Date.now() - (lastRun.get(site.id) ?? 0) < minGapMs) return false;
  await watchPages(site, { budgetMs, waiting: true });
  return true;
}

/**
 * A new version of the site just went live (the tag noticed, or the owner's AI said so): look at the pages a
 * couple of minutes later, once it has settled. Never more than once an hour per site (see autoGap); a deploy
 * inside that time gets its look when the time is up, so the last one is always seen.
 */
export function watchSoon(siteId: string, delayMs = 2 * 60_000): boolean {
  if (process.env.NODE_ENV === 'test' || timers.has(siteId)) return false;
  const wait = Math.max(delayMs, (lastRun.get(siteId) ?? 0) + autoGap(siteId) - Date.now());
  const t = setTimeout(async () => {
    timers.delete(siteId);
    // Somebody looked while we waited (the owner's AI, right after going live): wait out the time from that
    // look. A server with its hands full tries again in five minutes; saving visits comes first.
    if (Date.now() - (lastRun.get(siteId) ?? 0) < autoGap(siteId)) return void watchSoon(siteId, delayMs);
    if (busy()) return void watchSoon(siteId, 5 * 60_000);
    try {
      const site = getSite(siteId);
      if (site) {
        noteAutoLook(siteId);
        await watchPages(site);
      }
    } catch (e) {
      console.error('[guard]', siteId, (e as Error).message);
    }
  }, wait);
  (t as { unref?: () => void }).unref?.();
  timers.set(siteId, t);
  if (timers.size > 20_000) {
    for (const x of timers.values()) clearTimeout(x);
    timers.clear();
  }
  return true;
}
