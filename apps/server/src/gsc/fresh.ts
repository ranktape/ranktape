import { GSC, type GscRow } from '../db/clickhouse';
import { localMidnight } from '../api/period';

/** Google's days are Los Angeles days. */
export const LA = 'America/Los_Angeles';
const DAY = 86_400_000;

/**
 * Only the rows of each day's newest read. Every read of a day writes its query × page rows and then the
 * day's total row (query '' and page ''), all with the same `read_at`; the total goes last, so it marks a
 * finished read. A row that an earlier read had and the newest one doesn't keeps its old stamp, and stops
 * counting here. FINAL on both sides, so the two agree on which read is the newest of a day ("the last
 * inserted", as ReplacingMergeTree keeps it without a version column). Costs one read of the site's total
 * rows: one per day.
 */
export const LATEST_READ = `(date, read_at) IN (SELECT date, read_at FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '')`;
/** The same, for the days Google called final at that read. Every verdict reads only these. */
export const FINAL_READ = `(date, read_at) IN (SELECT date, read_at FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1)`;

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/**
 * Which days of an answer are final. Google's own line first: every day before `first_incomplete_date` is
 * final, that day and the later ones still count. When an answer doesn't carry it (the reference only
 * promises it when there is a day still being processed, and our questions sometimes have none), the rule is
 * the reference's other promise: the same question asked with dataState "final" "will include only finalized
 * data", so the days in that answer are final and every other day is still counting. Never a guess from the
 * calendar: a slow week at Google would make a fresh day count as final.
 */
export function finalRule(
  firstIncomplete: string | null | undefined,
  finalAnswer: Iterable<string> | null,
): (day: string) => boolean {
  if (firstIncomplete && /^\d{4}-\d{2}-\d{2}$/.test(firstIncomplete)) return (day) => day < firstIncomplete;
  const settled = new Set(finalAnswer ?? []);
  return (day) => settled.has(day);
}

/**
 * One row per search and page. Google can list two spellings of one address ("/x" and "/x/"), and we keep
 * them as one page; kept as two rows with the same key, the table would keep only one of them and lose the
 * other's clicks.
 */
export function addUpSpellings(rows: GscRow[]): GscRow[] {
  const by = new Map<string, GscRow>();
  for (const r of rows) {
    const key = `${r.date}\u0000${r.query}\u0000${r.page}\u0000${r.country}\u0000${r.device}`;
    const had = by.get(key);
    if (!had) {
      by.set(key, { ...r });
      continue;
    }
    const shown = had.impressions + r.impressions;
    had.position = shown
      ? (had.position * had.impressions + r.position * r.impressions) / shown
      : Math.min(had.position, r.position);
    had.clicks += r.clicks;
    had.impressions = shown;
  }
  return [...by.values()];
}

// "yesterday will probably end near…"

/**
 * How many pairs of (first read, final) a site needs before we say where a fresh day will end. The band below
 * is a split-conformal 80% band: with n past pairs it uses the ⌊(n+1)/10⌋-th smallest and the ⌈9(n+1)/10⌉-th
 * smallest of their growth, and then catches the final value at least 80% of the time on average, whatever
 * the shape of Google's delays, as long as tomorrow's delays are like the past ones. The smallest n for which
 * that band exists is 9, where it is simply the smallest and the largest growth and one odd day moves it a
 * lot. 14 is two weeks: each weekday twice, and a band guaranteed to catch at least 13 in 15.
 */
export const MIN_PAIRS = 14;
/** The newest pairs used: about two months, so a change in Google's delays shows within weeks. */
const MAX_PAIRS = 60;

export interface DayRead {
  date: string;
  /** when we read it, ms */
  at: number;
  final: boolean;
  clicks: number;
}

/**
 * A day Google changed after it had called it final: what it said first, what it says now, and when that
 * changed.
 */
interface Revised {
  date: string;
  was: number;
  now: number;
  at: number;
}

/**
 * Days Google changed after calling them final, like a revised official statistic: the first final read
 * against the latest. A day still counting that grows is not a revision (it was never called final); one that
 * grows and then is called final is not either.
 */
export function revisedDays(reads: DayRead[]): Revised[] {
  const by = new Map<string, DayRead[]>();
  for (const r of reads) {
    if (!r.final) continue;
    const list = by.get(r.date) ?? [];
    list.push(r);
    by.set(r.date, list);
  }
  const out: Revised[] = [];
  for (const [date, list] of by) {
    list.sort((a, b) => a.at - b.at);
    const first = list[0]!;
    const last = list[list.length - 1]!;
    if (last.clicks === first.clicks) continue;
    // When it changed: the first final read that no longer said the first number.
    const changed = list.find((r) => r.clicks !== first.clicks)!;
    out.push({ date, was: first.clicks, now: last.clicks, at: changed.at });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * A read's stamp: when this site was read, in ms. Two reads of one site in the same millisecond still get
 * different stamps (the newest read is the one that counts), and a site's stamps never go back. Kept per
 * site: one stamp for the whole server carried a later read of one site into another site's reads, so their
 * days looked older than they were.
 */
const lastStamp = new Map<string, number>();
export function readStamp(site: string, t: number): number {
  const at = Math.max(Math.floor(t), (lastStamp.get(site) ?? 0) + 1);
  lastStamp.set(site, at);
  return at;
}

/**
 * Whole days from the end of `date` in Los Angeles to the read: 0 is within the first 24 hours after the day
 * ended.
 */
export function ageOf(date: string, at: number): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor((at - localMidnight(y, m, d + 1, LA).getTime()) / DAY);
}

export interface Pair {
  date: string;
  seen: number;
  /** the day's final clicks */
  final: number;
}

/**
 * Past days read while still counting at this age, each with its final clicks. A day read twice at the same
 * age gives its newest read. Oldest first.
 */
export function pairsAt(reads: DayRead[], finals: Map<string, number>, age: number, before: string): Pair[] {
  const seen = new Map<string, DayRead>();
  for (const r of reads) {
    if (r.final || r.date >= before || !finals.has(r.date) || ageOf(r.date, r.at) !== age) continue;
    const had = seen.get(r.date);
    if (!had || r.at > had.at) seen.set(r.date, r);
  }
  return [...seen.values()]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((r) => ({ date: r.date, seen: r.clicks, final: finals.get(r.date)! }));
}

export interface Band {
  /** the middle: half the past days grew less than this, half more */
  likely: number;
  low: number;
  high: number;
  pairs: number;
}

/**
 * Where a day seen at `clicks` will probably end, from past pairs at the same age. Each pair's growth is
 * (final + 1) / (seen + 1): one is added to both, so a day first seen at 0 clicks still has a growth, and the
 * same growth is applied to today. null when there are fewer than MIN_PAIRS: no number at all, never a
 * made-up one.
 */
export function band(pairs: Pair[], clicks: number): Band | null {
  const used = pairs.slice(-MAX_PAIRS);
  const n = used.length;
  if (n < MIN_PAIRS) return null;
  const g = used.map((p) => (p.final + 1) / (p.seen + 1)).sort((a, b) => a - b);
  const lo = g[Math.floor((n + 1) / 10) - 1]!;
  const hi = g[Math.ceil((9 * (n + 1)) / 10) - 1]!;
  const mid = n % 2 ? g[(n - 1) / 2]! : (g[n / 2 - 1]! + g[n / 2]!) / 2;
  const at = (x: number) => (clicks + 1) * x - 1;
  return {
    likely: Math.max(0, Math.round(at(mid))),
    low: Math.max(0, Math.floor(at(lo) + 1e-9)),
    high: Math.max(0, Math.ceil(at(hi) - 1e-9)),
    pairs: n,
  };
}

/**
 * The band, checked on this site's own past: for each past pair with enough pairs before it, was its final
 * value inside the band those earlier pairs would have given? How often the band was right here, not in
 * theory.
 */
export function backtest(pairs: Pair[]): { inside: number; of: number } {
  let inside = 0;
  let of = 0;
  for (let i = MIN_PAIRS; i < pairs.length; i++) {
    const b = band(pairs.slice(0, i), pairs[i]!.seen);
    if (!b) continue;
    of++;
    if (pairs[i]!.final >= b.low && pairs[i]!.final <= b.high) inside++;
  }
  return { inside, of };
}

export interface Likely extends Band {
  /** how often this band caught the final value on this site's own past days */
  checked: { inside: number; of: number };
}

/**
 * Where a fresh day, read at `at` with `clicks` so far, will probably end. null until the site has enough
 * pairs.
 */
export function likelyEnd(
  day: { date: string; at: number; clicks: number },
  reads: DayRead[],
  finals: Map<string, number>,
): Likely | null {
  const pairs = pairsAt(reads, finals, ageOf(day.date, day.at), day.date);
  const b = band(pairs, day.clicks);
  return b ? { ...b, checked: backtest(pairs) } : null;
}
