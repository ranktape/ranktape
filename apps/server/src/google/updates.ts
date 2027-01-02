import {
  BUNDLED,
  mergeUpdates,
  parseComing,
  parseIncidents,
  UPDATES_FEED as FEED,
  type ComingUpdate,
  type GoogleUpdate,
} from '@ranktape/engine';
import { kvGet, kvSet } from '../db/app';
import { safeFetch } from '../growth/safe-fetch';
import { defineJob, enqueue } from '../ops/queue';

/**
 * Google's ranking updates, read once a day through the job queue and kept in kv. When the feed can't be
 * read, the last good copy stands, and the list read by hand is always there underneath. How the feed is
 * read, and the two things in it that are not what they look like: packages/engine/src/updates.ts, open to
 * everybody.
 */

export {
  BUNDLED,
  mergeUpdates,
  parseComing,
  parseIncidents,
  updatesBetween,
  UPDATES_FEED as FEED,
  type ComingUpdate,
  type GoogleUpdate,
} from '@ranktape/engine';

const KEY = 'google:updates';
const TRIED = 'google:updates:tried';
const DAY = 86_400_000;

type Fetch = (url: string) => Promise<{ status: number; text: string }>;
let fetcher: Fetch = (url) => safeFetch(url, { timeoutMs: 20_000, maxBytes: 2_000_000 });

/** Tests only: answer the feed from a function. */
export function useUpdatesFetch(f: Fetch | null): void {
  fetcher = f ?? ((url) => safeFetch(url, { timeoutMs: 20_000, maxBytes: 2_000_000 }));
  memo = null;
  seen = null;
}

interface Kept {
  at: number;
  list: GoogleUpdate[];
  coming?: ComingUpdate[];
}

let memo: { at: number; list: GoogleUpdate[] } | null = null;
const MEMO_MS = 10 * 60_000;

export async function googleUpdates(): Promise<GoogleUpdate[]> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.list;
  let list = BUNDLED;
  try {
    const kept = await kvGet<Kept>(KEY);
    if (kept?.list?.length) list = mergeUpdates(kept.list);
  } catch (e) {
    console.error('[google] updates: the kept copy could not be read, using the bundled dates', (e as Error).message);
  }
  memo = { at: Date.now(), list };
  return list;
}

/**
 * Reads the dashboard and keeps what it says. A failed read throws (the queue tries again) and changes
 * nothing.
 */
export async function refreshGoogleUpdates(now = Date.now()): Promise<number> {
  await kvSet(TRIED, { at: now });
  const res = await fetcher(FEED);
  if (res.status < 200 || res.status >= 300) throw new Error(`the Search Status Dashboard answered ${res.status}`);
  const said: unknown = JSON.parse(res.text);
  const list = parseIncidents(said);
  if (!list.length) throw new Error('the Search Status Dashboard listed no ranking updates');
  await kvSet(KEY, { at: now, list, coming: parseComing(said) } satisfies Kept);
  seen = null;
  memo = null;
  return list.length;
}

defineJob('google-updates', {
  run: async () => void (await refreshGoogleUpdates()),
  concurrency: 1,
  leaseMs: 60_000,
  maxTries: 3,
  timeoutMs: 2 * 60_000,
});

/**
 * Once a day: the job's name is the day, so however many servers ask, it runs once. After a failed read it is
 * tried again the next day, not every hour: the dashboard is Google's, and we read it politely.
 */
export async function planGoogleUpdates(now = Date.now()): Promise<boolean> {
  const [kept, tried] = await Promise.all([kvGet<Kept>(KEY), kvGet<{ at: number }>(TRIED)]);
  if (kept?.coming && now - kept.at < DAY) return false;
  if (tried?.at && now - tried.at < DAY) return false;
  return (await enqueue('google-updates', { id: `google-updates:day:${Math.floor(now / DAY)}` }, now)).added;
}

/** What Google Search is doing right now, for the sign-in page. */
export interface GoogleToday {
  /** moving: an update is rolling out. quiet: none is. unknown: we haven't been able to read it for two days. */
  state: 'moving' | 'quiet' | 'unknown';
  /** the one rolling out, or else the last one that finished */
  update: GoogleUpdate | null;
  coming: ComingUpdate | null;
  /** the last few, newest first */
  recent: GoogleUpdate[];
}

let seen: { at: number; kept: Kept | null } | null = null;

export async function googleToday(now = Date.now()): Promise<GoogleToday> {
  if (!seen || now - seen.at > MEMO_MS || now < seen.at) seen = { at: now, kept: await kvGet<Kept>(KEY) };
  const { kept } = seen;
  const recent = (kept?.list?.length ? mergeUpdates(kept.list) : BUNDLED).slice(0, 6);
  const fresh = Boolean(kept && now - kept.at < 2 * DAY);
  const moving = recent.find((u) => u.end === null) ?? null;
  // The one that ended last, which is not always the one that started last: a small one can come and go
  // inside a big one.
  const last = [...recent].sort((a, b) => (b.end ?? '').localeCompare(a.end ?? ''))[0] ?? null;
  return {
    state: !fresh ? 'unknown' : moving ? 'moving' : 'quiet',
    update: moving ?? last,
    coming: (fresh && kept?.coming?.[0]) || null,
    recent,
  };
}

export function startGoogleUpdates(): () => void {
  const tick = () =>
    void planGoogleUpdates().catch((e) => console.error('[google] updates plan', (e as Error).message));
  const first = setTimeout(tick, 90_000);
  const timer = setInterval(tick, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
