import { judge, normalRange, readerApp, type NormalWord } from '@ranktape/shared';
import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { SALE } from '../analytics/money';
import { freshAnswer } from '../api/fresh';
import { snapshot } from '../live/live';
import { listDeploys, type Deploy } from './deploys';

/**
 * The first hours of a release, while they happen: the visits since it went live, added up, against the same
 * hours of each of the last 28 days. For the card that stays beside the chat (mcp/cards/launch.js) and the
 * tool that opens it.
 *
 * Added up and not hour by hour, because a small site's hours are 0, 2, 1: one line that climbs says at once
 * whether this is more than usual. It says "more than usual for these hours", never "the release did it":
 * that is judged after 7, 14 and 28 full days (results.ts).
 */

const MIN = 60_000;
const DAY = 86_400_000;
const STEP = 15 * MIN;
const STEPS_A_DAY = DAY / STEP;
/** After two days the first hours are over, and the card shows how they went. */
const WATCH_MS = 2 * DAY;
const PAST_DAYS = 28;
/** How long an answer serves everybody looking at the same release. */
const FRESH_MS = 15_000;

interface FirstHours {
  release: { id: string; what: string; at: string; pages: string[] };
  /** false: the two days are over, and these are how they went */
  live: boolean;
  minutes: number;
  visits: number;
  /** what these hours usually bring, or null while the site is too new to tell */
  usual: { low: number; high: number; days: number } | null;
  word: NormalWord;
  online: number;
  ai: { reads: number; by: string[] };
  sales: { count: number; revenue: number; currency: string; first_after_min: number | null };
  says: string;
  /** minutes since the release, visits so far, and the usual low and high at that moment */
  line: Array<[number, number, number | null, number | null]>;
}

/**
 * Visits by the quarter of an hour they started in, counted from the release: 0 is its first 15 minutes, -1
 * the 15 before.
 */
type Quarters = Map<number, number>;

/**
 * Visits started in the quarters from `first` on, added up over `minutes`; a part of a quarter counts for its
 * part.
 */
function sum(q: Quarters, first: number, minutes: number): number {
  const whole = Math.floor(minutes / 15);
  let n = 0;
  for (let i = 0; i < whole; i++) n += q.get(first + i) ?? 0;
  return n + (q.get(first + whole) ?? 0) * (minutes / 15 - whole);
}

/**
 * The past days that can be compared: whole, before the release, and after the site's first visit (a day
 * before the site existed is not a day with no visits).
 */
export function comparable(past: Quarters, minutes: number): number[] {
  const oldest = Math.min(...past.keys());
  const need = Math.ceil(minutes / 15);
  const out: number[] = [];
  for (let d = 1; d <= PAST_DAYS; d++) {
    const from = -d * STEPS_A_DAY;
    if (from + need <= 0 && from >= oldest) out.push(d);
  }
  return out;
}

/**
 * The numbers of the card, from the counts alone. `minutes`: how long the release has been live, two days at
 * most.
 */
export function firstHours(
  since: Quarters,
  past: Quarters,
  minutes: number,
): Pick<FirstHours, 'visits' | 'usual' | 'word' | 'line'> {
  const days = comparable(past, minutes);
  const at = (d: number, m: number) => sum(past, -d * STEPS_A_DAY, m);
  // The visits so far are counted whole: a part of the last quarter is all there is of it.
  const soFar = (m: number) => {
    let n = 0;
    for (const [q, v] of since) if (q >= 0 && q * 15 < m) n += v;
    return n;
  };
  const visits = soFar(minutes);
  const now = days.map((d) => at(d, minutes));
  const range = normalRange(now);
  const step = minutes <= 12 * 60 ? 15 : 60;
  const stops = [...Array.from({ length: Math.ceil(minutes / step) }, (_, i) => i * step), minutes];
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    visits,
    usual: range ? { low: Math.round(range.low), high: Math.round(range.high), days: days.length } : null,
    word: judge(visits, now, range).word,
    line: stops.map((m) => {
      const r = range ? normalRange(days.map((d) => at(d, m))) : null;
      return [Math.round(m), m === minutes ? visits : soFar(m), r ? round(r.low) : null, r ? round(r.high) : null];
    }),
  };
}

/** "in the first 40 minutes", "in the first hour", "in the first 2 days" */
function howLong(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return m === 1 ? 'minute' : `${m} minutes`;
  if (m < 120) return 'hour';
  return m < 48 * 60 ? `${Math.floor(m / 60)} hours` : '2 days';
}

export function sayFirstHours(x: Pick<FirstHours, 'visits' | 'usual' | 'word' | 'minutes'>): string {
  const got = `${x.visits.toLocaleString('en-US')} ${x.visits === 1 ? 'visit' : 'visits'} in the first ${howLong(x.minutes)}.`;
  if (!x.usual) return `${got} The site is too new to say what is usual.`;
  const { low, high } = x.usual;
  return `${got} These hours usually bring ${low === high ? low.toLocaleString('en-US') : `${low.toLocaleString('en-US')} to ${high.toLocaleString('en-US')}`}.`;
}

/** Visits by quarter from the release, for those that started in [from, to). */
async function quarters(site: Site, release: number, from: number, to: number): Promise<Quarters> {
  const rows = await query<{ q: number; n: number }>(
    `SELECT q, count() AS n FROM (
       SELECT toInt32(floor((toUnixTimestamp64Milli(min(ts)) - {release:Int64}) / ${STEP})) AS q FROM ${EVENTS}
       WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= fromUnixTimestamp64Milli({from:Int64}) AND ts < fromUnixTimestamp64Milli({to:Int64})
       GROUP BY session_id
     ) GROUP BY q`,
    { site: site.id, release, from, to },
  );
  return new Map(rows.map((r) => [Number(r.q), Number(r.n)]));
}

async function read(site: Site, d: Deploy, now: number): Promise<FirstHours> {
  const until = Math.min(now, d.at + WATCH_MS);
  const minutes = Math.max(0, until - d.at) / MIN;
  const p = { site: site.id, at: d.at, until };
  const [past, since, bots, sales] = await Promise.all([
    // The days before the release don't change any more: read once, and kept for six hours.
    freshAnswer(
      site.id,
      `first-hours-past:${d.id}`,
      () => quarters(site, d.at, d.at - PAST_DAYS * DAY, d.at),
      6 * 60 * MIN,
    ),
    // Two hours earlier, so a visit that was already under way isn't counted as one the release brought.
    quarters(site, d.at, d.at - 120 * MIN, until),
    query<{ bot: string; org: string; n: number }>(
      `SELECT bot, org, count() AS n FROM ${BOT_HITS}
       WHERE site_id = {site:String} AND ts >= fromUnixTimestamp64Milli({at:Int64}) AND ts < fromUnixTimestamp64Milli({until:Int64}) AND verified != 2
       GROUP BY bot, org ORDER BY count() DESC`,
      p,
    ),
    query<{ n: number; revenue: number; first: number }>(
      `SELECT countIf(${SALE}) AS n, sum(revenue) AS revenue, toUnixTimestamp64Milli(minIf(ts, ${SALE})) AS first FROM ${EVENTS}
       WHERE site_id = {site:String} AND type = 'revenue' AND ts >= fromUnixTimestamp64Milli({at:Int64}) AND ts < fromUnixTimestamp64Milli({until:Int64})`,
      p,
    ),
  ]);
  const sold = Number(sales[0]?.n ?? 0);
  const x = { ...firstHours(since, past, minutes), minutes: Math.round(minutes) };
  return {
    release: {
      id: d.id,
      what:
        d.message ||
        (d.source === 'tracker' ? 'A new version' : `A new version${d.sha ? ` (${d.sha.slice(0, 7)})` : ''}`),
      at: new Date(d.at).toISOString(),
      pages: d.pages ?? [],
    },
    live: now - d.at < WATCH_MS,
    ...x,
    online: snapshot(site.id, { feed: 0 }).stats.online,
    ai: {
      reads: bots.reduce((n, b) => n + Number(b.n), 0),
      by: [...new Set(bots.map((b) => readerApp(b.bot, b.org)))].slice(0, 4),
    },
    sales: {
      count: sold,
      revenue: Number(sales[0]?.revenue ?? 0),
      currency: site.currency,
      first_after_min: sold ? Math.round((Number(sales[0]!.first) - d.at) / MIN) : null,
    },
    says: sayFirstHours(x),
  };
}

/**
 * The newest release's first hours, or null when nothing went live yet. Everybody looking shares one answer
 * for 15 seconds.
 */
export async function firstHoursOf(site: Site, now = Date.now()): Promise<FirstHours | null> {
  const [d] = await listDeploys(site.id, 1);
  if (!d) return null;
  return freshAnswer(site.id, `first-hours:${d.id}`, () => read(site, d, now), FRESH_MS);
}
