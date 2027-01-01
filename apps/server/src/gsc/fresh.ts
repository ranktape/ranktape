import { GSC, type GscRow } from '../db/clickhouse';
import { localMidnight } from '../api/period';

export const LA = 'America/Los_Angeles';
const DAY = 86_400_000;

export const LATEST_READ = `(date, read_at) IN (SELECT date, read_at FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '')`;
export const FINAL_READ = `(date, read_at) IN (SELECT date, read_at FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1)`;

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export function finalRule(
  firstIncomplete: string | null | undefined,
  finalAnswer: Iterable<string> | null,
): (day: string) => boolean {
  if (firstIncomplete && /^\d{4}-\d{2}-\d{2}$/.test(firstIncomplete)) return (day) => day < firstIncomplete;
  const settled = new Set(finalAnswer ?? []);
  return (day) => settled.has(day);
}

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

export const MIN_PAIRS = 14;
const MAX_PAIRS = 60;

export interface DayRead {
  date: string;
  at: number;
  final: boolean;
  clicks: number;
}

interface Revised {
  date: string;
  was: number;
  now: number;
  at: number;
}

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
    const changed = list.find((r) => r.clicks !== first.clicks)!;
    out.push({ date, was: first.clicks, now: last.clicks, at: changed.at });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

const lastStamp = new Map<string, number>();
export function readStamp(site: string, t: number): number {
  const at = Math.max(Math.floor(t), (lastStamp.get(site) ?? 0) + 1);
  lastStamp.set(site, at);
  return at;
}

export function ageOf(date: string, at: number): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor((at - localMidnight(y, m, d + 1, LA).getTime()) / DAY);
}

export interface Pair {
  date: string;
  seen: number;
  final: number;
}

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
  likely: number;
  low: number;
  high: number;
  pairs: number;
}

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
  checked: { inside: number; of: number };
}

export function likelyEnd(
  day: { date: string; at: number; clicks: number },
  reads: DayRead[],
  finals: Map<string, number>,
): Likely | null {
  const pairs = pairsAt(reads, finals, ageOf(day.date, day.at), day.date);
  const b = band(pairs, day.clicks);
  return b ? { ...b, checked: backtest(pairs) } : null;
}
