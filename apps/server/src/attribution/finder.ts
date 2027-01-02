import { BOT_INFO_URL, safeFetch, type FetchResult } from '../growth/safe-fetch';
import {
  hackerNewsTotal,
  parseBluesky,
  parseGitHub,
  parseHackerNews,
  parseLobsters,
  parseRedditAtom,
  parseStackOverflow,
  stackMeta,
  type ParseCtx,
} from './feeds';
import { isPublicDomain, siteHost, type SocialPost } from './posts';
import { lookupsFor, saveLookup, savePosts, type Lookup } from './store';
import { saveMentions, saveNameHits } from '../mentions/store';

/**
 * The post finder: looks for public posts that link to a site, on platforms with a free public search.
 *
 * Kept very light on purpose:
 *  - only on demand: a site is searched on a platform only when that platform sent it visitors recently
 *    and someone looks at the reports (there is no sweep over all sites);
 *  - one request at a time for the whole server, with a gap between two calls to the same platform, and
 *    the platform's own rate-limit headers, Retry-After and 429s respected with growing pauses;
 *  - each site and platform is searched again only after a few hours;
 *  - only the site's public domain is sent, through safeFetch (short timeout, size cap, no private addresses).
 *
 * The same worker runs name searches (NAME_PROVIDERS): posts that say the site's name, with or without a
 * link. They share each platform's gaps and limits with the link searches, so a platform is never asked twice
 * as often.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const UA = `RankTapePostFinder/1.0 (+${BOT_INFO_URL})`;
/** More waiting searches than this and new ones wait for the next look. */
const MAX_JOBS = 200;

export interface Provider {
  id: string;
  /** the source name visits from it carry */
  platform: string;
  /** what one search asks for, in order (name searches: by the site's names) */
  urls(domain: string, names: string[]): string[];
  parse(text: string, ctx: ParseCtx): SocialPost[];
  accept: string;
  /** least time between two calls to this platform */
  gapMs: number;
  /** how long one search stays fresh for a site */
  ttlMs: number;
  /** a 404 means the platform has nothing for this domain */
  emptyOn404?: boolean;
  /** a name search: keeps what says the name, saved as mentions */
  mode?: 'name';
  /** whose gaps and limits it shares (the platform's link search) */
  limiter?: string;
  /** how many results the whole search has, per name (one address per name) */
  total?(text: string): number | null;
}

export const PROVIDERS: Provider[] = [
  {
    id: 'reddit',
    platform: 'Reddit',
    // Posts that mention or link the domain, then link posts to it. The anonymous budget is about one call a
    // minute.
    urls: (d) => [
      `https://www.reddit.com/search.rss?q=${encodeURIComponent(d)}&sort=new&t=all&limit=50`,
      `https://www.reddit.com/domain/${encodeURIComponent(d)}/new.rss?limit=50`,
    ],
    parse: parseRedditAtom,
    accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5',
    gapMs: 20_000,
    ttlMs: 6 * HOUR,
  },
  {
    id: 'hackernews',
    platform: 'Hacker News',
    urls: (d) => [
      `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(d)}&tags=(story,comment)&hitsPerPage=50`,
    ],
    parse: parseHackerNews,
    accept: 'application/json',
    gapMs: 3_000,
    ttlMs: 3 * HOUR,
  },
  {
    id: 'bluesky',
    platform: 'Bluesky',
    urls: (d) => [
      `https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=*&domain=${encodeURIComponent(d)}&sort=latest&limit=50`,
    ],
    parse: parseBluesky,
    accept: 'application/json',
    gapMs: 3_000,
    ttlMs: 3 * HOUR,
  },
  {
    id: 'lobsters',
    platform: 'Lobsters',
    urls: (d) => [`https://lobste.rs/domains/${encodeURIComponent(d)}.json`],
    parse: parseLobsters,
    accept: 'application/json',
    gapMs: 6_000,
    ttlMs: 6 * HOUR,
    emptyOn404: true,
  },
  {
    id: 'stackoverflow',
    platform: 'Stack Overflow',
    // Without a key Stack Exchange allows 300 calls a day per server, so searches stay fresh longer.
    urls: (d) => [
      `https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=creation&q=${encodeURIComponent(d)}&site=stackoverflow&pagesize=50`,
    ],
    parse: parseStackOverflow,
    accept: 'application/json',
    gapMs: 6_000,
    ttlMs: 12 * HOUR,
  },
];

const quoted = (n: string) => encodeURIComponent(`"${n}"`);

/** Searches by name. Each address is checked again by findName: only text that says the name is kept. */
const NAME_PROVIDERS: Provider[] = [
  {
    id: 'name:hackernews',
    platform: 'Hacker News',
    urls: (_d, names) =>
      names.map(
        (n) => `https://hn.algolia.com/api/v1/search_by_date?query=${quoted(n)}&tags=(story,comment)&hitsPerPage=50`,
      ),
    parse: parseHackerNews,
    accept: 'application/json',
    gapMs: 3_000,
    ttlMs: 12 * HOUR,
    mode: 'name',
    limiter: 'hackernews',
    total: hackerNewsTotal,
  },
  {
    id: 'name:reddit',
    platform: 'Reddit',
    urls: (_d, names) => names.map((n) => `https://www.reddit.com/search.rss?q=${quoted(n)}&sort=new&t=all&limit=50`),
    parse: parseRedditAtom,
    accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5',
    gapMs: 20_000,
    ttlMs: 12 * HOUR,
    mode: 'name',
    limiter: 'reddit',
  },
  {
    id: 'name:bluesky',
    platform: 'Bluesky',
    urls: (_d, names) =>
      names.map((n) => `https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${quoted(n)}&sort=latest&limit=50`),
    parse: parseBluesky,
    accept: 'application/json',
    gapMs: 3_000,
    ttlMs: 12 * HOUR,
    mode: 'name',
    limiter: 'bluesky',
  },
  {
    id: 'name:github',
    platform: 'GitHub',
    // Without a key GitHub allows 10 searches a minute per server: issues and pull requests, then
    // repositories.
    urls: (_d, names) =>
      names.flatMap((n) => [
        `https://api.github.com/search/issues?q=${quoted(n)}&sort=created&order=desc&per_page=50`,
        `https://api.github.com/search/repositories?q=${quoted(n)}+in:name,description&sort=updated&per_page=50`,
      ]),
    parse: parseGitHub,
    accept: 'application/vnd.github+json',
    gapMs: 7_000,
    ttlMs: 12 * HOUR,
    mode: 'name',
  },
  {
    id: 'name:stackoverflow',
    platform: 'Stack Overflow',
    urls: (_d, names) =>
      names.map(
        (n) =>
          `https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=creation&q=${quoted(n)}&site=stackoverflow&pagesize=50`,
      ),
    parse: parseStackOverflow,
    accept: 'application/json',
    gapMs: 6_000,
    ttlMs: 24 * HOUR,
    mode: 'name',
    limiter: 'stackoverflow',
  },
];

const providerFor = (platform: string) => PROVIDERS.find((p) => p.platform === platform);
const limiterOf = (p: Provider) => p.limiter ?? p.id;

/**
 * searching: the first search is waiting or running · found / none: searched · error, blocked: the platform
 * didn't answer (we try again later) · unsupported: no free search there · private: not a public website
 */
export type FinderStatus = 'searching' | 'found' | 'none' | 'error' | 'blocked' | 'unsupported' | 'private';

export interface FinderState {
  status: FinderStatus;
  checked_at: number;
  /** a new search is waiting or running */
  refreshing: boolean;
}

type Fetcher = (
  url: string,
  opts: { timeoutMs: number; maxBytes: number; headers: Record<string, string> },
) => Promise<Pick<FetchResult, 'status' | 'headers' | 'text'>>;
let fetcher: Fetcher = safeFetch;
/** Tests replace the network. */
export function setFetcher(f: Fetcher | null): void {
  fetcher = f ?? safeFetch;
}

interface Job {
  siteId: string;
  domain: string;
  /** name searches: the names asked for */
  names: string[];
  provider: Provider;
  step: number;
  found: SocialPost[];
  /** name searches: results the whole search has, per name */
  totals: Record<string, number>;
  tries: number;
}

const jobs = new Map<string, Job>();
/** per platform: no call before this time */
const nextAt = new Map<string, number>();
/** per platform: rate limits in a row */
const strikes = new Map<string, number>();
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;

const states = new Map<string, { at: number; byProvider: Record<string, Lookup> }>();

async function lookupState(siteId: string): Promise<Record<string, Lookup>> {
  const hit = states.get(siteId);
  if (hit && Date.now() - hit.at < MIN) return hit.byProvider;
  const byProvider = Object.fromEntries((await lookupsFor(siteId)).map((l) => [l.provider, l]));
  if (states.size > 20_000) states.clear();
  states.set(siteId, { at: Date.now(), byProvider });
  return byProvider;
}

function statusOf(l: Lookup | undefined): FinderStatus {
  if (!l) return 'searching';
  return l.status === 'ok' ? (l.found ? 'found' : 'none') : l.status === 'blocked' ? 'blocked' : 'error';
}

/**
 * The site wants posts from this platform (it sent visitors). Starts a search when the last one is stale, and
 * says where things stand. Never waits for the network.
 */
export async function want(
  site: { id: string; domain: string },
  platform: string,
  now = Date.now(),
): Promise<FinderState> {
  const provider = providerFor(platform);
  if (!provider) return { status: 'unsupported', checked_at: 0, refreshing: false };
  if (!isPublicDomain(site.domain)) return { status: 'private', checked_at: 0, refreshing: false };
  const l = (await lookupState(site.id))[provider.id];
  const key = `${site.id}|${provider.id}`;
  if (jobs.has(key)) return { status: statusOf(l), checked_at: l?.checked_at ?? 0, refreshing: true };
  if (l && l.next_at > now) return { status: statusOf(l), checked_at: l.checked_at, refreshing: false };
  if (jobs.size >= MAX_JOBS) return { status: statusOf(l), checked_at: l?.checked_at ?? 0, refreshing: false };
  jobs.set(key, {
    siteId: site.id,
    domain: siteHost(site.domain),
    names: [],
    provider,
    step: 0,
    found: [],
    totals: {},
    tries: 0,
  });
  void pump();
  return { status: statusOf(l), checked_at: l?.checked_at ?? 0, refreshing: true };
}

/**
 * Someone is looking at who says the site's name: starts each name search whose last one is stale, and says
 * where each stands. Never waits for the network. New names start fresh (forgetNameSearches).
 */
export async function wantNames(
  site: { id: string; domain: string },
  names: string[],
  now = Date.now(),
): Promise<Record<string, FinderState>> {
  const out: Record<string, FinderState> = {};
  if (!isPublicDomain(site.domain)) {
    for (const p of NAME_PROVIDERS) out[p.platform] = { status: 'private', checked_at: 0, refreshing: false };
    return out;
  }
  const byProvider = await lookupState(site.id);
  for (const provider of NAME_PROVIDERS) {
    const l = byProvider[provider.id];
    const key = `${site.id}|${provider.id}`;
    const state = (refreshing: boolean): FinderState => ({
      status: statusOf(l),
      checked_at: l?.checked_at ?? 0,
      refreshing,
    });
    if (!names.length) out[provider.platform] = { status: 'none', checked_at: 0, refreshing: false };
    else if (jobs.has(key)) out[provider.platform] = state(true);
    else if ((l && l.next_at > now) || jobs.size >= MAX_JOBS) out[provider.platform] = state(false);
    else {
      jobs.set(key, {
        siteId: site.id,
        domain: siteHost(site.domain),
        names: names.slice(0, 3),
        provider,
        step: 0,
        found: [],
        totals: {},
        tries: 0,
      });
      out[provider.platform] = state(true);
    }
  }
  void pump();
  return out;
}

function schedule(ms: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(
    () => {
      timer = null;
      void pump();
    },
    Math.max(250, Math.min(ms, 15 * MIN)),
  );
  (timer as { unref?: () => void }).unref?.();
}

/** The one worker: picks the next search whose platform may be called now. */
async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (jobs.size) {
      const now = Date.now();
      let pick: Job | null = null;
      let wait = Infinity;
      for (const j of jobs.values()) {
        const t = nextAt.get(limiterOf(j.provider)) ?? 0;
        if (t <= now) {
          pick = j;
          break;
        }
        wait = Math.min(wait, t - now);
      }
      if (!pick) {
        schedule(wait);
        return;
      }
      try {
        await step(pick);
      } catch (e) {
        console.error('[posts] search failed', pick.provider.id, (e as Error).message);
        await finish(pick, 'error', (e as Error).message);
      }
    }
  } finally {
    running = false;
  }
}

function seconds(v: string | null): number | null {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : null;
}

async function step(job: Job): Promise<void> {
  const id = limiterOf(job.provider);
  const urls = job.provider.urls(job.domain, job.names);
  const url = urls[job.step]!;
  nextAt.set(id, Date.now() + job.provider.gapMs);
  let res: Pick<FetchResult, 'status' | 'headers' | 'text'>;
  try {
    res = await fetcher(url, {
      timeoutMs: 10_000,
      maxBytes: 1_500_000,
      headers: { 'User-Agent': UA, Accept: job.provider.accept },
    });
  } catch (e) {
    return retry(job, 2 * MIN, (e as Error).message || 'network error');
  }
  // The platform's own budget: when it says none is left, wait for its reset.
  const remaining = Number(res.headers.get('x-ratelimit-remaining') ?? NaN);
  const reset = seconds(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(remaining) && remaining < 1 && reset !== null)
    nextAt.set(id, Math.max(nextAt.get(id) ?? 0, Date.now() + Math.min(reset, 3600) * 1000 + 1500));

  if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
    const n = (strikes.get(id) ?? 0) + 1;
    strikes.set(id, n);
    const asked = Math.max(seconds(res.headers.get('retry-after')) ?? 0, res.status === 429 ? (reset ?? 0) : 0) * 1000;
    return retry(
      job,
      Math.min(Math.max(asked, 2 * MIN * 2 ** (n - 1)), HOUR),
      `${res.status === 429 ? 'rate limited' : 'unavailable'} (${res.status})`,
    );
  }
  if (res.status === 401 || res.status === 403) {
    nextAt.set(id, Date.now() + 30 * MIN);
    return finish(job, 'blocked', `refused (${res.status})`);
  }
  if (res.status === 404 && job.provider.emptyOn404) {
    // Nothing on this platform for the domain.
  } else if (res.status !== 200) {
    return finish(job, 'error', `HTTP ${res.status}`);
  } else {
    strikes.set(id, 0);
    job.found.push(
      ...job.provider.parse(
        res.text,
        job.provider.mode === 'name' ? { domain: job.domain, names: job.names } : { domain: job.domain },
      ),
    );
    const total = job.provider.total?.(res.text);
    if (total != null && job.names[job.step]) job.totals[job.names[job.step]!] = total;
    if (id === 'stackoverflow') {
      const meta = stackMeta(res.text);
      if (meta.backoff) nextAt.set(id, Math.max(nextAt.get(id) ?? 0, Date.now() + meta.backoff * 1000));
      if (meta.quotaRemaining !== null && meta.quotaRemaining < 20) nextAt.set(id, Date.now() + 6 * HOUR);
    }
  }
  job.step++;
  if (job.step >= urls.length) await finish(job, 'ok');
}

async function retry(job: Job, waitMs: number, error: string): Promise<void> {
  const id = limiterOf(job.provider);
  nextAt.set(id, Math.max(nextAt.get(id) ?? 0, Date.now() + waitMs));
  job.tries++;
  if (job.tries >= 3) await finish(job, 'error', error);
}

async function finish(job: Job, status: 'ok' | 'error' | 'blocked', error = ''): Promise<void> {
  const key = `${job.siteId}|${job.provider.id}`;
  if (!jobs.has(key)) return;
  jobs.delete(key);
  const now = Date.now();
  try {
    const named = job.provider.mode === 'name';
    if (named) {
      if (job.found.length) await saveMentions(job.siteId, job.found, now);
      if (Object.keys(job.totals).length) await saveNameHits(job.siteId, job.totals);
    } else if (job.found.length) await savePosts(job.siteId, job.found, now);
    const prev = (await lookupState(job.siteId))[job.provider.id];
    const ttl = status === 'ok' ? job.provider.ttlMs : status === 'blocked' ? 24 * HOUR : 2 * HOUR;
    // A little randomness so many sites don't come due at the same moment.
    const next = now + ttl + Math.round(Math.random() * Math.min(ttl * 0.2, 45 * MIN));
    const l: Lookup = {
      provider: job.provider.id,
      checked_at: now,
      next_at: next,
      status,
      found: status === 'ok' ? new Set(job.found.map((p) => p.external_id)).size : (prev?.found ?? 0),
      fails: status === 'ok' ? 0 : (prev?.fails ?? 0) + 1,
      error,
    };
    await saveLookup(job.siteId, l);
    const cached = states.get(job.siteId);
    if (cached) cached.byProvider[job.provider.id] = l;
    if (status !== 'ok')
      console.warn(`[posts] ${job.provider.platform} ${named ? 'name ' : ''}search for ${job.domain}: ${error}`);
  } catch (e) {
    console.error('[posts] could not save a search', (e as Error).message);
  }
}

/** The site's names changed: drop its waiting name searches and what we remember of the last ones. */
export function forgetNameSearches(siteId: string): void {
  for (const p of NAME_PROVIDERS) jobs.delete(`${siteId}|${p.id}`);
  states.delete(siteId);
}

/** Run every waiting search now, ignoring the gaps (tests only). */
export async function drainForTests(): Promise<void> {
  for (let i = 0; i < 500 && (jobs.size || running); i++) {
    nextAt.clear();
    await pump();
    await Bun.sleep(1);
  }
}
