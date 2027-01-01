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

export async function planGoogleUpdates(now = Date.now()): Promise<boolean> {
  const [kept, tried] = await Promise.all([kvGet<Kept>(KEY), kvGet<{ at: number }>(TRIED)]);
  if (kept?.coming && now - kept.at < DAY) return false;
  if (tried?.at && now - tried.at < DAY) return false;
  return (await enqueue('google-updates', { id: `google-updates:day:${Math.floor(now / DAY)}` }, now)).added;
}

export interface GoogleToday {
  state: 'moving' | 'quiet' | 'unknown';
  update: GoogleUpdate | null;
  coming: ComingUpdate | null;
  recent: GoogleUpdate[];
}

let seen: { at: number; kept: Kept | null } | null = null;

export async function googleToday(now = Date.now()): Promise<GoogleToday> {
  if (!seen || now - seen.at > MEMO_MS || now < seen.at) seen = { at: now, kept: await kvGet<Kept>(KEY) };
  const { kept } = seen;
  const recent = (kept?.list?.length ? mergeUpdates(kept.list) : BUNDLED).slice(0, 6);
  const fresh = Boolean(kept && now - kept.at < 2 * DAY);
  const moving = recent.find((u) => u.end === null) ?? null;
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
