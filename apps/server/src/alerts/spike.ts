import { EVENTS, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';

export const STEP_MS = 5 * 60_000;
/** The quiet time after an alarm, and the length of a block. */
export const QUIET_MS = 3 * 3_600_000;
export const BLOCKS_PER_DAY = 86_400_000 / QUIET_MS;
export const HISTORY_DAYS = 90;
export const HISTORY_BLOCKS = HISTORY_DAYS * BLOCKS_PER_DAY;
/** A week of blocks: how busy the site has been lately. */
export const LEVEL_BLOCKS = 7 * BLOCKS_PER_DAY;
/** False alarms a site may get in a month (30 days), at most. */
export const BUDGET = 1;
const BLOCKS_PER_MONTH = 30 * BLOCKS_PER_DAY;
/** Fewer visits than this in 15 minutes is never a spike: not worth a buzz on someone's phone. */
export const MIN_SPIKE = 5;
/**
 * The rule before this one. Still the rule until a site has 30 days, and for an owner who typed their own
 * numbers.
 */
export const OLD_RULE = { factor: 3, minVisitors: 20 } as const;

/**
 * Which rank of n past blocks is the line: the most that keeps the expected false alarms within BUDGET a
 * month.
 */
export const rankFor = (n: number): number => Math.floor(((n + 1) * BUDGET) / BLOCKS_PER_MONTH);

/**
 * For each block, the average of the busiest 15 minutes of the (up to) week of blocks before it; 0 for the
 * first.
 */
export function levels(tops: readonly number[]): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let x = 0; x < tops.length; x++) {
    out.push(x ? sum / Math.min(x, LEVEL_BLOCKS) : 0);
    sum += tops[x]!;
    if (x >= LEVEL_BLOCKS) sum -= tops[x - LEVEL_BLOCKS]!;
  }
  return out;
}

/** How busy 15 minutes were, for how busy the week before was. */
export const scoreFor = (visits: number, level: number): number => (visits + 1) / (level + 1);

/**
 * The old fixed rule: 15 minutes at least `factor` times the same 15 minutes' 7-day average, and at least
 * `min`.
 */
export const oldRule = (cur: number, base: number, factor: number, min: number): boolean =>
  cur >= min && cur >= factor * Math.max(base, 1);

/**
 * The owner's own numbers, exactly as typed. null: the automatic line. The old form always saved 3× and 20
 * with the alert, typed or not, so that pair without `own: true` means "never changed" and moves to the
 * automatic line.
 */
export function ownLine(c: Record<string, unknown>): { factor: number; minVisitors: number } | null {
  const has = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (c.own === false || (c.own !== true && !has(c.factor) && !has(c.minVisitors))) return null;
  const factor = has(c.factor) ? (c.factor as number) : OLD_RULE.factor;
  const minVisitors = has(c.minVisitors) ? (c.minVisitors as number) : OLD_RULE.minVisitors;
  if (c.own !== true && factor === OLD_RULE.factor && minVisitors === OLD_RULE.minVisitors) return null;
  return { factor, minVisitors };
}

// the site's blocks, kept with the alert

/**
 * What the alert keeps: each block's busiest 15 minutes (visits), from block `from` up to (not including)
 * `to`.
 */
export interface History {
  from: number;
  to: number;
  /** the first block with a visit: the week after it sets the level, and blocks before that don't count */
  since: number | null;
  tops: number[];
}

/** What the history says now. */
export interface Learned {
  /** how busy the last week was (the average block's busiest 15 minutes) */
  level: number;
  /** the blocks that count, in order: their score, and their busiest 15 minutes in visits */
  scores: number[];
  visits: number[];
  /** the line, as a score; null under 30 days */
  bar: number | null;
  rank: number;
}

export function learn(h: History): Learned {
  const lv = levels(h.tops);
  const level = h.tops.length
    ? h.tops.slice(-LEVEL_BLOCKS).reduce((a, b) => a + b, 0) / Math.min(h.tops.length, LEVEL_BLOCKS)
    : 0;
  const scores: number[] = [];
  const visits: number[] = [];
  const start = h.since === null ? h.tops.length : Math.max(h.since - h.from + LEVEL_BLOCKS, LEVEL_BLOCKS);
  for (let x = start; x < h.tops.length; x++) {
    scores.push(scoreFor(h.tops[x]!, lv[x]!));
    visits.push(h.tops[x]!);
  }
  const rank = rankFor(scores.length);
  const bar = rank >= 1 ? [...scores].sort((a, b) => b - a)[rank - 1]! : null;
  return { level, scores, visits, bar, rank };
}

/** Whether 15 minutes with this many visits go over the learned line. */
export const overLine = (l: Learned, cur: number): boolean =>
  l.bar !== null && cur >= MIN_SPIKE && scoreFor(cur, l.level) > l.bar;

/** The fewest visits in 15 minutes that would go over the line now. */
export const needs = (l: Learned): number | null =>
  l.bar === null ? null : Math.max(MIN_SPIKE, Math.floor(l.bar * (l.level + 1) - 1 + 1e-9) + 1);

/** How many blocks that count had 15 minutes at least as busy as this, for their week. */
export const timesSeen = (l: Learned, cur: number): number => {
  const s = scoreFor(cur, l.level);
  return l.scores.reduce((n, x) => n + (x >= s ? 1 : 0), 0);
};

const TIMES = ['never', 'once', 'twice'];
/** "A 15 minutes like this happened twice in the last 90 days." */
export function howUnusual(l: Learned, cur: number): string {
  const days = Math.max(1, Math.round(l.scores.length / BLOCKS_PER_DAY));
  const span =
    days >= HISTORY_DAYS ? `the last ${HISTORY_DAYS} days` : `the last ${days} ${days === 1 ? 'day' : 'days'}`;
  const seen = timesSeen(l, cur);
  if (seen) return `A 15 minutes like this happened ${TIMES[seen] ?? `${seen} times`} in ${span}.`;
  const busiest = Math.max(0, ...l.visits);
  return `Nothing like it in ${span}: the busiest 15 minutes had ${busiest} ${busiest === 1 ? 'visit' : 'visits'}.`;
}

const blockOf = (ms: number): number => Math.floor(ms / QUIET_MS);

/**
 * Each 3-hour block's busiest 15 minutes, for blocks [fromBlock, toBlock): the visits with a page opened in
 * the 15 minutes before each 5-minute step, as the check counts them. Each page view is in the three
 * 15-minute windows that end on the next three 5-minute steps. Blocks with no visit are left out.
 */
async function blockTops(siteId: string, fromBlock: number, toBlock: number): Promise<Map<number, number>> {
  if (toBlock <= fromBlock) return new Map();
  const from = (fromBlock * QUIET_MS) / 1000;
  const to = (toBlock * QUIET_MS) / 1000;
  const rows = await query<{ b: number; top: number }>(
    `SELECT intDiv(w - 1, ${QUIET_MS / 1000}) AS b, max(n) AS top FROM (
       SELECT w, uniq(session_id) AS n FROM (
         SELECT session_id, arrayJoin([e, e + 300, e + 600]) AS w FROM (
           SELECT session_id, toUInt32(toStartOfFiveMinutes(ts)) + 300 AS e FROM ${EVENTS}
           WHERE site_id = {site:String} AND ${OPENED_PAGE}
             AND ts >= fromUnixTimestamp({from:UInt32}) - INTERVAL 15 MINUTE AND ts < fromUnixTimestamp({to:UInt32})
         )
       )
       WHERE w > {from:UInt32} AND w <= {to:UInt32}
       GROUP BY w
     ) GROUP BY b`,
    { site: siteId, from, to },
  );
  return new Map(rows.map((r) => [Number(r.b), Number(r.top)]));
}

/**
 * The history brought up to the last whole block before `now`, reading only the blocks it doesn't have yet
 * (97 days the first time, then a few hours at most). Blocks older than that are let go.
 */
export async function freshHistory(siteId: string, had: History | undefined, now: number): Promise<History> {
  const to = blockOf(now);
  const from = to - HISTORY_BLOCKS - LEVEL_BLOCKS;
  const known =
    had && Array.isArray(had.tops) && had.to > from && had.to <= to && had.tops.length === had.to - had.from
      ? had
      : undefined;
  const start = known ? known.to : from;
  const read = await blockTops(siteId, start, to);
  const tops: number[] = [];
  let since = known?.since ?? null;
  for (let b = from; b < to; b++) {
    const v = b < start ? (known!.tops[b - known!.from] ?? 0) : (read.get(b) ?? 0);
    if (since === null && v > 0) since = b;
    tops.push(v);
  }
  if (since !== null && since < from) since = from;
  return { from, to, since, tops };
}
