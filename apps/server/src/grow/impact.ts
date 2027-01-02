import type { Site } from '../db/app';
import { EVENTS, GSC, chTime, query } from '../db/clickhouse';
import { NET_REVENUE } from '../analytics/money';
import { OPENED_PAGE } from '../analytics/counted';
import { addDays, daysFrom } from '../gsc/fresh';

/**
 * Did traffic actually move? The same number of days before and after a moment (a test, or a deploy), from
 * real visits. Search engines and AI tools take time to react, so this says "too early" for the first week,
 * and it never claims the change caused the difference: many things can move traffic.
 */
export interface ImpactSide {
  visitors: number;
  google: number;
  aiAnswers: number;
  revenue: number;
  clicks: number;
  impressions: number;
}

export interface Impact {
  since: number;
  days: number;
  tooEarly: boolean;
  before: ImpactSide;
  after: ImpactSide;
  hasSearchConsole: boolean;
  /**
   * the days of Google's numbers compared on each side: only days Google called final, so it can be fewer
   * than `days`
   */
  searchDays: number;
}

const DAY = 86_400_000;
const MAX_DAYS = 28;

async function side(site: Site, from: number, to: number): Promise<Omit<ImpactSide, 'clicks' | 'impressions'>> {
  const rows = await query<{ visitors: number; google: number; ai: number; revenue: number }>(
    `SELECT uniqIf(visitor_id, ${OPENED_PAGE}) AS visitors,
            uniqIf(visitor_id, ${OPENED_PAGE} AND channel = 'organic_search') AS google,
            uniqIf(visitor_id, ${OPENED_PAGE} AND channel = 'ai_search') AS ai,
            round(${NET_REVENUE}, 2) AS revenue
     FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`,
    { site: site.id, from: chTime(from), to: chTime(to) },
  );
  const r = rows[0];
  return {
    visitors: Number(r?.visitors ?? 0),
    google: Number(r?.google ?? 0),
    aiAnswers: Number(r?.ai ?? 0),
    revenue: Number(r?.revenue ?? 0),
  };
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Google's days to compare: the after side stops at the last day Google called final, and the before side has
 * the same number of days. Google's newest days are still being counted (2-3 days behind), so comparing whole
 * windows would set a part-counted end against a whole beginning: a drop that isn't there. `lastFinal` null:
 * no final day yet.
 */
export function searchSides(
  since: number,
  days: number,
  lastFinal: string | null,
): { before: [string, string]; after: [string, string]; days: number } {
  const start = day(since);
  const want = addDays(start, Math.max(days, 1));
  const end = lastFinal && lastFinal >= start ? (addDays(lastFinal, 1) < want ? addDays(lastFinal, 1) : want) : start;
  const n = daysFrom(start, end);
  return { before: [addDays(start, -n), start], after: [start, end], days: n };
}

async function searchConsole(
  site: Site,
  from: string,
  to: string,
): Promise<{ clicks: number; impressions: number; rows: number }> {
  const rows = await query<{ clk: number; imp: number; n: number }>(
    `SELECT sum(clicks) AS clk, sum(impressions) AS imp, count() AS n FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {from:Date} AND date < {to:Date}`,
    { site: site.id, from, to },
  );
  return { clicks: Number(rows[0]?.clk ?? 0), impressions: Number(rows[0]?.imp ?? 0), rows: Number(rows[0]?.n ?? 0) };
}

export async function impactSince(site: Site, since: number, now = Date.now()): Promise<Impact> {
  const elapsed = Math.max(0, now - since);
  const days = Math.min(MAX_DAYS, Math.floor(elapsed / DAY));
  const span = Math.max(days, 1) * DAY;
  const [last] = await query<{ d: string }>(
    `SELECT toString(max(date)) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  const g = searchSides(since, days, last?.d && last.d !== '1970-01-01' ? last.d : null);
  const [b, a, gb, ga] = await Promise.all([
    side(site, since - span, since),
    side(site, since, since + span),
    searchConsole(site, ...g.before),
    searchConsole(site, ...g.after),
  ]);
  return {
    since,
    days,
    tooEarly: days < 7,
    before: { ...b, clicks: gb.clicks, impressions: gb.impressions },
    after: { ...a, clicks: ga.clicks, impressions: ga.impressions },
    hasSearchConsole: g.days > 0 && gb.rows + ga.rows > 0,
    searchDays: g.days,
  };
}
