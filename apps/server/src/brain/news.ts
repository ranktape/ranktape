import { brainWeek, NEWS_FEEDS, parseNews, type BrainWeek, type News, type Reading } from '@ranktape/engine';
import { kvGet, kvSet } from '../db/app';
import { db } from '../db/sql';
import { googleToday, googleUpdates } from '../google/updates';
import { safeFetch } from '../growth/safe-fetch';
import { why } from '../lib/fellback';
import { defineJob, enqueue } from '../ops/queue';

/**
 * The part of the week that is the same for every website: what Google is doing, what Google and Bing wrote,
 * and which of our rules still stand on their page. The feeds are read once a day through the queue and kept
 * in kv; a feed that doesn't open keeps what it said last. How they are read and what the week makes of them
 * is open to everybody (packages/engine/src/news.ts and week.ts), so `ranktape week` and the dashboard say
 * the same.
 */

const KEY = 'brain:news';
const DAY = 86_400_000;
/** Kept from each feed: a quarter of a year of Google's own changes is about forty. */
const KEPT = 80;

const open = (url: string) => safeFetch(url, { timeoutMs: 20_000, maxBytes: 3_000_000 });

interface Kept {
  at: number;
  feeds: Record<string, { at: number; items: News[] }>;
}

/** Reads the feeds and keeps what they say. When not one opens it throws, and the queue tries again. */
async function refreshNews(now = Date.now()): Promise<number> {
  const old = (await kvGet<Kept>(KEY))?.feeds ?? {};
  const feeds: Kept['feeds'] = {};
  let read = 0;
  for (const feed of NEWS_FEEDS) {
    try {
      const page = await open(feed.url);
      if (page.status !== 200) throw new Error(`it answered ${page.status}`);
      const items = parseNews(page.text, feed);
      // An empty feed is far more likely a changed format than a year without a word.
      if (!items.length) throw new Error('it had nothing we could read');
      feeds[feed.url] = { at: now, items: items.slice(0, KEPT) };
      read++;
    } catch (e) {
      console.error(`[brain] ${feed.url} could not be read, keeping what it said last:`, why(e));
      if (old[feed.url]) feeds[feed.url] = old[feed.url]!;
    }
  }
  if (!read) throw new Error("none of the search engines' feeds opened");
  await kvSet(KEY, { at: now, feeds } satisfies Kept);
  memo = null;
  return read;
}

defineJob('brain-news', {
  run: async () => void (await refreshNews()),
  concurrency: 1,
  leaseMs: 60_000,
  maxTries: 3,
  timeoutMs: 3 * 60_000,
});

/** Once a day: the job's name is the day, so however many servers ask, it runs once. */
async function planNews(now = Date.now()): Promise<boolean> {
  const kept = await kvGet<Kept>(KEY);
  if (kept && now - kept.at < DAY) return false;
  return (await enqueue('brain-news', { id: `brain-news:day:${Math.floor(now / DAY)}` }, now)).added;
}

export function startBrainNews(): () => void {
  const tick = () => void planNews().catch((e) => console.error('[brain] planning the news', why(e)));
  const first = setTimeout(tick, 100_000);
  const timer = setInterval(tick, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export interface TheWeek {
  week: BrainWeek;
  /** false: Google's status page hasn't opened for two days, so what Google is doing now is not known */
  sure: boolean;
}

let memo: { at: number; week: TheWeek } | null = null;
const MEMO_MS = 10 * 60_000;

/** The week everybody shares, worked out from what was read. */
export async function theWeek(now = Date.now()): Promise<TheWeek> {
  if (memo && now >= memo.at && now - memo.at < MEMO_MS) return memo.week;
  const [updates, today, news, readings] = await Promise.all([
    googleUpdates(),
    googleToday(now),
    kvGet<Kept>(KEY),
    db.all<{ claim_id: string; state: Reading['state'] }>('SELECT claim_id, state FROM rule_checks'),
  ]);
  const week: TheWeek = {
    week: brainWeek({
      now,
      updates,
      coming: today.coming ? [today.coming] : [],
      news: Object.values(news?.feeds ?? {}).flatMap((f) => f.items),
      readings: readings.map((r) => ({ id: r.claim_id, state: r.state })),
    }),
    sure: today.state !== 'unknown',
  };
  memo = { at: now, week };
  return week;
}
