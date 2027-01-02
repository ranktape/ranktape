import { cleanDays, OLD_TOOLS, oldTool, type OldDay, type OldLine, type OldTool } from '@ranktape/shared/src/old/days';
import type { Site } from '../db/app';
import { localDateKey } from '../api/period';
import { OUTSIDE, command, insertRows, query, type OutsideRow } from '../db/clickhouse';
import { tell } from '../lib/fellback';
import { integrationFor } from '../revenue/integrations';

/**
 * Old numbers: what Google Analytics, Plausible, Umami, Fathom or Matomo counted before RankTape did. Only
 * this file does, and connect.ts for its one line on the tile.
 */

/**
 * Who may stand on the chart. Supabase keeps its new accounts in the same table, and those are nobody's
 * visits.
 */
const NAMES: Record<string, string> = {
  ga4: 'Google Analytics',
  ...Object.fromEntries(OLD_TOOLS.map((t) => [t.id, t.name])),
};

function known(tz: unknown): tz is string {
  if (typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch (e) {
    tell('[old] a time zone we have no clock for', tz, e);
    return false;
  }
}

/** Whether two zones have the same time all year, whatever they are called (Calcutta and Kolkata). */
export function sameClock(a: string, b: string, year = new Date().getUTCFullYear()): boolean {
  if (a === b) return true;
  if (!known(a) || !known(b)) return false;
  const at = (tz: string, t: number) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(t);
  return Array.from({ length: 12 }, (_, m) => Date.UTC(year, m, 15, 12)).every((t) => at(a, t) === at(b, t));
}

const cityOf = (tz: string): string => tz.split('/').pop()!.replaceAll('_', ' ');

/** A tool with numbers here: all it has of days that ended before `today`. */
const setsOf = (siteId: string, tools: string[], today: string) =>
  query<{ provider: string; first_day: string; last_day: string; all_visits: number; all_views: number }>(
    `SELECT provider, toString(min(date)) AS first_day, toString(max(date)) AS last_day, sum(visits) AS all_visits, sum(views) AS all_views
     FROM ${OUTSIDE} FINAL WHERE site_id = {site:String} AND provider IN {tools:Array(String)} AND dim = '' AND date < {today:Date}
     GROUP BY provider ORDER BY provider`,
    { site: siteId, tools, today },
  );

/**
 * Every tool with numbers here, and its days from `from` to `to`. A day that isn't over is left out: half a
 * day drawn as a whole one looks like a crash. Google's days end by the property's own clock, which can be
 * hours behind the site's.
 */
export async function oldNumbers(site: Site, from: string, to: string, now = new Date()): Promise<OldLine[]> {
  const today = localDateKey(now, site.timezone);
  let sets = await setsOf(site.id, Object.keys(NAMES), today);
  if (!sets.length) return [];
  const google = sets.some((s) => s.provider === 'ga4') ? await integrationFor(site.id, 'ga4') : null;
  const theirs = google?.config.timeZone;
  const there = known(theirs) ? localDateKey(now, theirs) : today;
  const theirToday = there < today ? there : today;
  if (theirToday < today)
    sets = [...sets.filter((s) => s.provider !== 'ga4'), ...(await setsOf(site.id, ['ga4'], theirToday))].sort(
      (a, b) => (a.provider < b.provider ? -1 : 1),
    );
  const rows = await query<{ provider: string; on_day: string; people: number; visits: number; views: number }>(
    `SELECT provider, toString(date) AS on_day, people, visits, views
     FROM ${OUTSIDE} FINAL WHERE site_id = {site:String} AND provider IN {tools:Array(String)} AND dim = ''
       AND date BETWEEN {from:Date} AND {to:Date} AND date < if(provider = 'ga4', {theirToday:Date}, {today:Date}) ORDER BY provider, date`,
    { site: site.id, tools: Object.keys(NAMES), from, to, today, theirToday },
  );
  return sets.map((s) => ({
    id: s.provider,
    name: NAMES[s.provider]!,
    views: oldTool(s.provider)?.views ?? 'page views',
    from: s.first_day,
    to: s.last_day,
    visits: Number(s.all_visits),
    pages: Number(s.all_views),
    clock:
      s.provider === 'ga4' && typeof theirs === 'string' && !sameClock(theirs, site.timezone) ? cityOf(theirs) : null,
    days: rows
      .filter((r) => r.provider === s.provider)
      .map((r) => [r.on_day, Number(r.people), Number(r.visits), Number(r.views)]),
  }));
}

/** The database takes an insert into at most 100 months at once, and an old site has more. */
const MONTHS_AT_ONCE = 60;

/**
 * Days read out of a tool's file, on the owner's own computer. A day that was here from the same tool is
 * written over.
 */
export async function keepOld(site: Site, tool: OldTool, raw: unknown, now = new Date()): Promise<OldDay[] | null> {
  const days = cleanDays(raw, localDateKey(now, site.timezone));
  if (!days) return null;
  const rows: OutsideRow[] = days.map((d) => ({
    site_id: site.id,
    provider: tool,
    date: d.date,
    dim: '',
    key: '',
    visits: d.visits,
    people: d.people,
    views: d.views,
  }));
  for (let i = 0; i < rows.length; ) {
    const months = new Set<string>();
    let j = i;
    for (; j < rows.length; j++) {
      months.add(rows[j]!.date.slice(0, 7));
      if (months.size > MONTHS_AT_ONCE) break;
    }
    await insertRows(OUTSIDE, rows.slice(i, j));
    i = j;
  }
  return days;
}

/** Gone when this returns: the chart is asked again straight after. */
export const dropOld = (site: Site, tool: OldTool): Promise<void> =>
  command(`DELETE FROM ${OUTSIDE} WHERE site_id = {site:String} AND provider = {tool:String}`, { site: site.id, tool });
