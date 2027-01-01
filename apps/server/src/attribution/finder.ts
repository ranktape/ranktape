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

const MIN = 60_000;
const HOUR = 60 * MIN;
const UA = `RankTapePostFinder/1.0 (+${BOT_INFO_URL})`;
const MAX_JOBS = 200;

export interface Provider {
  id: string;
  platform: string;
  urls(domain: string, names: string[]): string[];
  parse(text: string, ctx: ParseCtx): SocialPost[];
  accept: string;
  gapMs: number;
  ttlMs: number;
  emptyOn404?: boolean;
  mode?: 'name';
  limiter?: string;
  total?(text: string): number | null;
}

export const PROVIDERS: Provider[] = [
  {
    id: 'reddit',
    platform: 'Reddit',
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

export type FinderStatus = 'searching' | 'found' | 'none' | 'error' | 'blocked' | 'unsupported' | 'private';

export interface FinderState {
  status: FinderStatus;
  checked_at: number;
  refreshing: boolean;
}

type Fetcher = (
  url: string,
  opts: { timeoutMs: number; maxBytes: number; headers: Record<string, string> },
) => Promise<Pick<FetchResult, 'status' | 'headers' | 'text'>>;
let fetcher: Fetcher = safeFetch;

interface Job {
  siteId: string;
  domain: string;
  names: string[];
  provider: Provider;
  step: number;
  found: SocialPost[];
  totals: Record<string, number>;
  tries: number;
}

const jobs = new Map<string, Job>();
const nextAt = new Map<string, number>();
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

export function forgetNameSearches(siteId: string): void {
  for (const p of NAME_PROVIDERS) jobs.delete(`${siteId}|${p.id}`);
  states.delete(siteId);
}
