/**
 * The brain's reads, for one site's night. Every ClickHouse read goes through `query()` (its turn in the
 * line, its time limit), every count uses the dashboard's own rules (OPENED_PAGE, money.ts's SALE), and every
 * day is the site's own local day.
 *
 * Cost per site per night: one read of ~215 days of the site's page views and sales grouped by day, one tiny
 * Search Console read; and only when a number fired, two reads of 29 days (hours, bot-like visits), one split
 * of 29 days, and the releases from Postgres.
 */
import { db, type Site } from '../db/app';
import { EVENTS, GSC, chTime, lostRows, query, savesStuckMs } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { SALE } from '../analytics/money';
import { localMidnight } from '../api/period';
import { googleUpdates } from '../google/updates';
import { HISTORY, MIN_HISTORY, REPLAY, type Metric, type SeriesIn } from './detect';
import { splitQuery, type SegRow } from './diagnose';
import { changedPages, type DeployFact, type GuardFacts } from './doubt';
import type { NightData } from './think';

const DAY = 86_400_000;
/** Days read before the judged day: the history, the replay, and one spare. */
const SPAN = HISTORY + REPLAY + 1;
/**
 * Search Console's numbers settle about three days late. The day judged is that far back, and it is judged
 * only once Google has called it final (gsc/fresh.ts): a day it is still counting is "not yet", whatever it
 * shows.
 */
const GOOGLE_LAG_DAYS = 3;

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

/** The instant a local day starts, in the site's time zone. */
export function dayStart(day: string, tz: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return localMidnight(y, m, d, tz).getTime();
}

/** Consecutive days from the first with data (never a run of zeros before the site began) to `to`. */
export function fill(
  rows: Array<{ d: string; n: number }>,
  from: string,
  to: string,
  metric: Metric,
  start?: string,
): SeriesIn {
  const by = new Map(rows.filter((r) => r.d >= from && r.d <= to).map((r) => [r.d, Number(r.n)]));
  const first = start ?? [...by.keys()].sort()[0];
  if (!first || first > to) return { metric, days: [], values: [] };
  const days = daysBetween(first > from ? first : from, to);
  return { metric, days, values: days.map((d) => by.get(d) ?? 0) };
}

/**
 * Google's clicks for the brain, from the days Google called final (`fin` 1) only. The day is judged only
 * once Google has called it final: a missing or still-counting day is "not yet", never a day of zero clicks,
 * and never a drop.
 */
export function googleSeries(
  rows: Array<{ d: string; n: number; fin: number }>,
  from: string,
  day: string,
): SeriesIn | null {
  const settled = rows.filter((r) => Number(r.fin) === 1);
  return settled.some((r) => r.d === day) ? fill(settled, from, day, 'google') : null;
}

/** A release's `pages` column (a JSON list of paths); a row that isn't a list is logged and read as none. */
function pageList(raw: unknown): string[] {
  try {
    const v = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch (e) {
    console.error('[notice] a release whose pages are not a list', (e as Error).message);
    return [];
  }
}

export async function nightData(site: Site, day: string, now = Date.now()): Promise<NightData> {
  const tz = site.timezone || 'UTC';
  const bounds = (d: string) => ({ dayStart: dayStart(d, tz), dayEnd: dayStart(addDays(d, 1), tz) });
  const from = addDays(day, -SPAN);
  const googleDay = addDays(day, -GOOGLE_LAG_DAYS);
  const gFrom = addDays(googleDay, -SPAN);
  // Last year: 60 days before the same date and 2 after, enough for that date's own baseline.
  const ly = addDays(day, -365);
  const lyFrom = addDays(ly, -60);
  const lyTo = addDays(ly, 2);
  const params = {
    site: site.id,
    tz,
    from: chTime(dayStart(from, tz)),
    to: chTime(dayStart(addDays(day, 1), tz)),
    lyFrom: chTime(dayStart(lyFrom, tz)),
    lyTo: chTime(dayStart(addDays(lyTo, 1), tz)),
    gFrom,
    gTo: googleDay,
    lyFromD: lyFrom,
    lyToD: lyTo,
  };
  const eventsSql = `SELECT toString(toDate(ts, {tz:String})) AS d,
      uniqExactIf(session_id, ${OPENED_PAGE}) AS visits,
      uniqExactIf(session_id, ${OPENED_PAGE} AND channel = 'ai_search') AS ai,
      countIf(${SALE}) AS sales
    FROM ${EVENTS}
    WHERE site_id = {site:String} AND type IN ('pageview', 'revenue')
      AND ((ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}) OR (ts >= {lyFrom:DateTime64(3, 'UTC')} AND ts < {lyTo:DateTime64(3, 'UTC')}))
    GROUP BY toDate(ts, {tz:String})
    ORDER BY toDate(ts, {tz:String})`;
  const googleSql = `SELECT toString(date) AS d, sum(clicks) AS n, min(final) AS fin FROM ${GSC} FINAL
    WHERE site_id = {site:String} AND query = '' AND page = ''
      AND ((date >= {gFrom:Date} AND date <= {gTo:Date}) OR (date >= {lyFromD:Date} AND date <= {lyToD:Date}))
    GROUP BY date
    ORDER BY date`;
  const [events, google] = await Promise.all([
    query<{ d: string; visits: number; ai: number; sales: number }>(eventsSql, params),
    query<{ d: string; n: number; fin: number }>(googleSql, params),
  ]);
  const pick = (k: 'visits' | 'ai' | 'sales') => events.map((r) => ({ d: r.d, n: Number(r[k]) }));
  // A site starts on its first day with a page opened; Google on its first day with a row.
  const started = events.find((r) => r.d >= from && Number(r.visits) > 0)?.d;
  const series: SeriesIn[] = [];
  if (started) for (const k of ['visits', 'ai', 'sales'] as const) series.push(fill(pick(k), from, day, k, started));
  const settled = google.filter((r) => Number(r.fin) === 1);
  const g = googleSeries(google, gFrom, googleDay);
  if (g) series.push(g);
  // A number that never reached 10 in the whole window can't move by the 5 a finding needs: not worth
  // scoring.
  const useful = series.filter((s) => s.values.length > MIN_HISTORY && s.values.reduce((a, b) => a + b, 0) >= 10);

  const lastYear: NightData['lastYear'] = {};
  const lyStarted = events.find((r) => r.d >= lyFrom && r.d <= lyTo && Number(r.visits) > 0)?.d;
  for (const k of ['visits', 'ai', 'sales'] as const) {
    const s = fill(pick(k), lyFrom, lyTo, k, lyStarted);
    // Only when the site was live then, with enough days before the date for its own baseline.
    if (s.days.indexOf(ly) > MIN_HISTORY) lastYear[k] = s;
  }
  const gly = fill(settled, lyFrom, lyTo, 'google');
  if (gly.days.indexOf(ly) > MIN_HISTORY) lastYear.google = gly;

  const b = bounds(day);
  const base = { site: site.id, tz, day, from: chTime(dayStart(addDays(day, -28), tz)), to: chTime(b.dayEnd) };
  let deploys: Promise<DeployFact[]> | null = null;
  const readDeploys = () =>
    (deploys ??= db
      .all<
        Omit<DeployFact, 'pages'> & { pages: string }
      >('SELECT at, sha, message, page, pages FROM deploys WHERE site_id = ? AND at >= ? AND at < ? ORDER BY at DESC LIMIT 50', site.id, b.dayStart - 14 * DAY, b.dayEnd)
      .then((rows) =>
        rows.map((r) => ({ at: Number(r.at), sha: r.sha, message: r.message, page: r.page, pages: pageList(r.pages) })),
      ));
  const host = site.domain.replace(/^www\./, '').replace(/:\d+$/, '');

  return {
    day,
    googleDay,
    series: useful,
    lastYear,
    seriesQuery: { sql: `${eventsSql};\n${googleSql}`, params },
    bounds,
    deploys: readDeploys,
    async updates() {
      try {
        return await googleUpdates();
      } catch (e) {
        console.error('[notice] could not read Google updates', (e as Error).message);
        return null;
      }
    },
    async guard(): Promise<GuardFacts> {
      const [hours, bots] = await Promise.all([
        query<{ h: number; on_day: number; n_before: number }>(
          `SELECT toHour(ts, {tz:String}) AS h, countIf(toDate(ts, {tz:String}) = {day:Date}) AS on_day, countIf(toDate(ts, {tz:String}) != {day:Date}) AS n_before
           FROM ${EVENTS} WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
           GROUP BY toHour(ts, {tz:String}) ORDER BY toHour(ts, {tz:String})`,
          base,
        ),
        query<{ v_day: number; b_day: number; v_before: number; b_before: number; days_before: number }>(
          `SELECT countIf(s_day = {day:Date}) AS v_day, countIf(s_day = {day:Date} AND pv = 1 AND eng = 0) AS b_day,
                  countIf(s_day != {day:Date}) AS v_before, countIf(s_day != {day:Date} AND pv = 1 AND eng = 0) AS b_before,
                  uniqExactIf(s_day, s_day != {day:Date}) AS days_before
           FROM (
             SELECT session_id, toDate(ts, {tz:String}) AS s_day, countIf(${OPENED_PAGE}) AS pv, sum(engaged_ms) AS eng
             FROM ${EVENTS} WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
             GROUP BY session_id, toDate(ts, {tz:String})
             HAVING pv > 0
           )`,
          base,
        ),
      ]);
      const bt = bots[0];
      const daysBefore = Math.max(1, Number(bt?.days_before ?? 0));
      const now24 = new Array<number>(24).fill(0);
      const usual24 = new Array<number>(24).fill(0);
      for (const r of hours) {
        now24[Number(r.h)] = Number(r.on_day);
        usual24[Number(r.h)] = Number(r.n_before) / daysBefore;
      }
      return {
        dayOver: now >= b.dayEnd + 2 * 3_600_000,
        savesStuckMs: savesStuckMs(now),
        lostRows: lostRows(),
        googleIn: null,
        hours: { now: now24, usual: usual24 },
        bots:
          bt && Number(bt.v_before) > 0
            ? { now: Number(bt.b_day), visits: Number(bt.v_day), usualShare: Number(bt.b_before) / Number(bt.v_before) }
            : null,
      };
    },
    async split(metric: Metric, d: string): Promise<{ rows: SegRow[]; query: ReturnType<typeof splitQuery> }> {
      const w = bounds(d);
      const changed = changedPages(await readDeploys());
      const pages =
        metric === 'google'
          ? changed.map((p) => `${host}${p.startsWith('/') ? p : `/${p}`}`.replace(/\/$/, '') || host)
          : changed;
      const q = splitQuery(
        metric,
        {
          site: site.id,
          tz,
          day: d,
          from: chTime(dayStart(addDays(d, -28), tz)),
          to: chTime(w.dayEnd),
          fromDay: addDays(d, -28),
        },
        pages,
      );
      const rows = await query<{ dim: string; value: string; n_now: number; n_base: number }>(q.sql, q.params);
      return {
        rows: rows.map((r) => ({ dim: r.dim, value: r.value, now: Number(r.n_now), base: Number(r.n_base) })),
        query: q,
      };
    },
  };
}
