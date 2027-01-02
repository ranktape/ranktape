import { FILE_ADDRESS } from '@ranktape/engine';
import { EVENTS, SIGNALS, BOT_HITS, chTime, query } from '../db/clickhouse';
import type { Site } from '../db/app';
import { globToRegex } from '../lib/http';
import { keyPagesProblem } from '../lib/glob';
import { getGoal, goalCondition, listGoals } from '../analytics/goals';
import { STUCK_SQL, UNSURE_SQL } from '../analytics/verdict';
import { OPENED_PAGE } from '../analytics/counted';
import { robotsKeptOut } from '../ingest/receipt';
import { stats as liveStats } from '../live/live';
import { anonName, faceSeed } from '../lib/names';
import { datesKey, freshAnswer } from './fresh';
import { bucketKeys, type Period } from './period';
import { NET_REVENUE, NEW_SALE, REFUND, SALE } from '../analytics/money';
import { orElse, tell } from '../lib/fellback';

/** Session-level dimensions people can break down and filter by. */
export const SESSION_DIMS = [
  'channel',
  'source',
  'ai_engine',
  'referrer_host',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'link_id',
  'entry_path',
  'hostname',
  'country',
  'region',
  'city',
  'device',
  'browser',
  'os',
] as const;
export type SessionDim = (typeof SESSION_DIMS)[number];
export type Dimension = SessionDim | 'page' | 'event';

/**
 * Filters: equality on any session dimension, plus "visits that…" filters: page (viewed a page, globs
 * allowed), event (did an event), goal (completed a goal id).
 */
export const BEHAVIOR_FILTERS = ['page', 'event', 'goal'] as const;
export type Filters = Partial<Record<SessionDim | (typeof BEHAVIOR_FILTERS)[number], string>>;

/**
 * Pages that usually show buying intent. Sites can set their own (settings.keyPages). Whole words at the
 * start of a path part only: /pricing and /buy-now count, /blog/late-payment-tips does not.
 */
const KEY_WORDS =
  '(pricing|plans?|checkout|cart|basket|buy|sign-?up|register|subscribe|orders?|pay|payments?|upgrade|billing|purchase|(free-|start-)?trial|get-started|book-a-demo|request-a-demo|contact-sales)';
const KEY_PAGE_RE = `(?i)(^|/)${KEY_WORDS}([/._-]|$)`;
export function keyPageRe(site: Site): string {
  return site.settings.keyPages && !keyPagesProblem(site.settings.keyPages)
    ? '(?i)' + site.settings.keyPages
    : KEY_PAGE_RE;
}

// small-sample statistics

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, error < 1.5e-7). */
function normCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/**
 * Two-sided p-value that two conversion rates (x1/n1 vs x2/n2) really differ. The test needs about 5 expected
 * successes and failures in each group; with less than that it says 1 (can't tell).
 */
export function pDiff(x1: number, n1: number, x2: number, n2: number): number {
  if (n1 < 1 || n2 < 1) return 1;
  const p = (x1 + x2) / (n1 + n2);
  if (Math.min(n1, n2) * Math.min(p, 1 - p) < 5) return 1;
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return 1;
  const z = Math.abs(x1 / n1 - x2 / n2) / se;
  return 2 * (1 - normCdf(z));
}

/**
 * Two counts over equally long periods (visitors this week vs last week): p-value that the rate really
 * changed.
 */
export function pCounts(a: number, b: number): number {
  if (a + b < 10) return 1;
  return 2 * (1 - normCdf(Math.abs(a - b) / Math.sqrt(a + b)));
}

/** Chance of seeing nobody at all when we'd expect `expected` (exact, fine for small numbers). */
export function pNone(expected: number): number {
  return Math.exp(-Math.max(0, expected));
}

export function confidenceOf(p: number): 'high' | 'medium' | 'low' | null {
  return p < 0.01 ? 'high' : p < 0.05 ? 'medium' : p < 0.1 ? 'low' : null;
}

// report cache

/**
 * Reports several cards ask for at the same time (and the findings built on them) are worked out once, and
 * again only when the site's data has changed. A period that ends "now" is the same report for that minute.
 */
/**
 * On a busy site these are worked out again at most this often, however many dashboards are open. The story
 * above the cards is 20 questions to the database, almost half of what opening the dashboard costs, and
 * nobody needs it to the second: the numbers above it stay live.
 */
const STEADY_MS: Record<string, number> = { insights: 60_000, behavior: 30_000, hidden: 60_000, ghosts: 60_000 };

export function cachedReport<T>(kind: string, site: Site, p: Period, f: Filters, fn: () => Promise<T>): Promise<T> {
  return freshAnswer(site.id, `${kind}|${p.tz}|${datesKey(p)}|${JSON.stringify(f)}`, fn, STEADY_MS[kind] ?? 0);
}

export interface Q {
  where: string;
  params: Record<string, unknown>;
}

/** Turn query-string params (f.country=IN, f.page=/pricing…) into Filters. */
export function readFilters(q: Record<string, string>): Filters {
  const f: Filters = {};
  for (const dim of [...SESSION_DIMS, ...BEHAVIOR_FILTERS]) {
    const v = q[`f.${dim}`];
    if (v !== undefined && v.length <= 500) f[dim] = v;
  }
  return f;
}

export async function scope(site: Site, from: Date, to: Date, filters: Filters = {}): Promise<Q> {
  const params: Record<string, unknown> = { site: site.id, from: chTime(from), to: chTime(to) };
  return narrow(
    site,
    "site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}",
    params,
    filters,
    'session_id',
  );
}

export interface Span {
  from: Date;
  to: Date;
}

/**
 * Rows in any of several periods, and `w`: which one each row falls in (0 for the first). Each period is
 * filtered as `scope` filters one: a "visits that…" filter keeps a visit in period 3 only if it did that
 * thing in period 3. The periods must be in time order and must not overlap.
 */
export async function windowScope(site: Site, windows: Span[], filters: Filters = {}): Promise<Q & { w: string }> {
  if (!windows.length) throw new Error('windowScope needs at least one period');
  const params: Record<string, unknown> = { site: site.id };
  windows.forEach((x, i) => {
    if (x.to.getTime() <= x.from.getTime() || (i && x.from.getTime() < windows[i - 1]!.to.getTime()))
      throw new Error('windowScope: periods out of order or overlapping');
    params[`wf${i}`] = chTime(x.from);
    params[`wt${i}`] = chTime(x.to);
  });
  const end = (i: number) => `{wt${i}:DateTime64(3, 'UTC')}`;
  // OR of ranges: the primary key (site_id, toDate(ts)) still skips every day between them.
  const range = `site_id = {site:String} AND (${windows.map((_, i) => `(ts >= {wf${i}:DateTime64(3, 'UTC')} AND ts < ${end(i)})`).join(' OR ')})`;
  // Every row is in one of the periods, so the first period that ends after it is its own.
  const w =
    windows.length > 1
      ? `multiIf(${windows
          .slice(0, -1)
          .map((_, i) => `ts < ${end(i)}, ${i}`)
          .join(', ')}, ${windows.length - 1})`
      : '0';
  return { ...(await narrow(site, range, params, filters, `session_id, ${w}`)), w };
}

/** The dimension filters and "visits that…" filters, on top of a range of rows. `visit`: what one visit is. */
async function narrow(
  site: Site,
  range: string,
  params: Record<string, unknown>,
  filters: Filters,
  visit: string,
): Promise<Q> {
  let where = range;
  for (const dim of SESSION_DIMS) {
    const v = filters[dim];
    if (v !== undefined) {
      where += ` AND ${dim} = {f_${dim}:String}`;
      params[`f_${dim}`] = v;
    }
  }
  // "Visits that…" filters keep whole sessions, so every number on the page describes those visits.
  const key = visit === 'session_id' ? visit : `(${visit})`;
  const sub = (cond: string) => ` AND ${key} IN (SELECT ${visit} FROM ${EVENTS} WHERE ${range} AND ${cond})`;
  if (filters.page) {
    params.f_page = globToRegex(filters.page);
    where += sub(`type = 'pageview' AND match(path, {f_page:String})`);
  }
  if (filters.event) {
    params.f_event = filters.event;
    where += sub(`type IN ('event', 'revenue') AND name = {f_event:String}`);
  }
  if (filters.goal) {
    const g = await getGoal(site.id, filters.goal);
    where += g ? sub(goalCondition(g, 'f_goal', params)) : ' AND 0';
  }
  return { where, params };
}

export function tzLiteral(tz: string): string {
  return `'${tz.replace(/[^A-Za-z0-9_/+-]/g, '')}'`;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

interface Totals {
  pageviews: number;
  revenue: number;
  refunds: number;
  orders: number;
  customers: number;
}
interface SessionStats {
  bounce_rate: number;
  avg_engaged_s: number;
}

type Visitors = { visitors: number; sessions: number; converted: number; goal_converted: number };

/**
 * The pulse's numbers as SQL: one definition for one period (`totals`, the numbers on Home) and for many at
 * once (`windowTotals`, the same numbers in past periods, for "is today normal?", api/normal.ts). `w`: which
 * period a row falls in, when there are several.
 */
function totalsSql(where: string, goalExpr: string, w?: string): [string, string] {
  const per = w ? `${w} AS w, ` : '';
  const outer = w ? 'w, ' : '';
  const by = w ? ' GROUP BY w' : '';
  return [
    `SELECT ${per}countIf(type = 'pageview') AS pageviews,
              round(${NET_REVENUE}, 2) AS revenue, round(-sumIf(revenue, ${REFUND}), 2) AS refunds,
              countIf(${SALE}) AS orders, uniqExactIf(visitor_id, ${SALE}) AS customers
       FROM ${EVENTS} WHERE ${where}${by}`,
    // People and visits in one pass (a visit belongs to one person: ingest keys it by site and visitor). Each
    // visit's rows are added up once, then each person's visits. Both are counted one by one: ClickHouse's
    // `uniq` keeps 32 bits of an id, so it takes two visits for one now and then, and the parts no longer add
    // up to the whole.
    //  - visitors, how many of them paid in this period (renewals from past customers are not conversions), and how
    //    many completed any goal (sites that track signups but take no payments still get a real rate);
    //  - a bounce: a visit of one page, under 10 seconds, and nothing done (a signup or a sale on that one page is not
    //    a bounce), out of the visits that opened a page; and the time a visit spends on its pages.
    // Grouped by person and visit together, so payment rows with no visit of their own stay with their
    // person.
    `SELECT ${outer}countIf(seen) AS visitors, sum(visits) AS sessions, countIf(seen AND paid) AS converted, countIf(seen AND goal) AS goal_converted,
            round(sum(bounced) / greatest(sum(visits), 1) * 100, 1) AS bounce_rate, round(sum(ms) / sum(visits) / 1000) AS avg_engaged_s
     FROM (
       SELECT ${outer}visitor_id, max(pv > 0) AS seen, max(sold) AS paid, max(reached) AS goal, countIf(pv > 0) AS visits,
              countIf(pv > 0 AND pv <= 1 AND engaged < 10000 AND acts = 0) AS bounced, sumIf(engaged, pv > 0) AS ms
       FROM (
         SELECT ${per}visitor_id, session_id, countIf(${OPENED_PAGE}) AS pv, sumIf(engaged_ms, type = 'engagement') AS engaged,
                countIf(type IN ('event', 'revenue', 'identify') AND NOT startsWith(name, 'Outbound')) AS acts,
                max(${NEW_SALE}) AS sold, max(${goalExpr}) AS reached
         FROM ${EVENTS} WHERE ${where} GROUP BY ${outer}visitor_id, session_id)
       GROUP BY ${outer}visitor_id)${by}`,
  ];
}

const NO_TOTALS: Totals = { pageviews: 0, revenue: 0, refunds: 0, orders: 0, customers: 0 };

/** The rates and averages, from the counts (the same arithmetic for every period). */
function finish(
  x: Totals,
  vis: Visitors = { visitors: 0, sessions: 0, converted: 0, goal_converted: 0 },
  y: SessionStats = { bounce_rate: 0, avg_engaged_s: 0 },
  hasGoals: boolean,
) {
  const gross = x.revenue + x.refunds;
  return {
    ...x,
    visitors: vis.visitors,
    sessions: vis.sessions,
    converted: vis.converted,
    bounce_rate: y.bounce_rate || 0,
    avg_engaged_s: y.avg_engaged_s || 0,
    conversion_rate: pct(vis.converted, vis.visitors),
    goal_converted: vis.goal_converted,
    goal_conversion_rate: pct(vis.goal_converted, vis.visitors),
    has_goals: hasGoals,
    revenue_per_visitor: vis.visitors ? Math.round((x.revenue / vis.visitors) * 100) / 100 : 0,
    avg_order_value: x.orders ? Math.round((gross / x.orders) * 100) / 100 : 0,
  };
}

type PeriodTotals = ReturnType<typeof finish>;

async function goalsOf(site: Site, params: Record<string, unknown>) {
  const goals = await listGoals(site.id);
  return {
    has: goals.length > 0,
    expr: goals.length ? `(${goals.map((g, i) => goalCondition(g, `cg${i}`, params)).join(' OR ')})` : '0',
  };
}

/**
 * Payments that arrive by webhook can be rows of their own (a renewal, or a sale we could not match to a
 * visit). They count toward revenue, never toward visitors or visits (who counts: analytics/counted.ts).
 */
async function totals(site: Site, from: Date, to: Date, f: Filters): Promise<PeriodTotals> {
  const { where, params } = await scope(site, from, to, f);
  const goals = await goalsOf(site, params);
  const [a, b] = totalsSql(where, goals.expr);
  const [t, v] = await Promise.all([query<Totals>(a, params), query<Visitors & SessionStats>(b, params)]);
  return finish(t[0]!, v[0], v[0], goals.has);
}

/**
 * The same numbers as `totals`, in several periods at once (in time order, not overlapping): one answer per
 * period, in their order. Two reads, whatever the number of periods; the days between them are never read.
 */
export async function windowTotals(site: Site, windows: Span[], f: Filters = {}): Promise<PeriodTotals[]> {
  const { where, params, w } = await windowScope(site, windows, f);
  const goals = await goalsOf(site, params);
  const [a, b] = totalsSql(where, goals.expr, w);
  const [t, v] = await Promise.all([
    query<Totals & { w: number }>(a, params),
    query<Visitors & SessionStats & { w: number }>(b, params),
  ]);
  const by = <T extends { w: number }>(rows: T[]) =>
    new Map(rows.map(({ w: i, ...r }) => [Number(i), r as Omit<T, 'w'>]));
  const [tt, vv] = [by(t), by(v)];
  return windows.map((_, i) => finish(tt.get(i) ?? NO_TOTALS, vv.get(i), vv.get(i), goals.has));
}

const firstVisits = new Map<string, number>();

/**
 * When this site got its first visit, whatever dates are on screen. null means it truly never had one, which
 * is the only time anyone should be told to install the script. If we can't tell right now, undefined: say
 * nothing.
 */
export async function firstVisitAt(site: Site): Promise<number | null | undefined> {
  const known = firstVisits.get(site.id);
  if (known) return known;
  try {
    const [row] = await query<{ at: number }>(
      `SELECT toUnixTimestamp64Milli(ts) AS at FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' ORDER BY site_id, toDate(ts), session_id, ts LIMIT 1`,
      { site: site.id },
    );
    if (row?.at) {
      if (firstVisits.size > 100_000) firstVisits.clear();
      firstVisits.set(site.id, Number(row.at));
      return Number(row.at);
    }
    // Someone on the site right now, whose visit is still on its way to the database.
    return liveStats(site.id).online > 0 ? Date.now() : null;
  } catch (e) {
    tell('[stats] finding the first visit', site.domain, e);
    return undefined;
  }
}

/**
 * The numbers at the top. Worked out once per version of the site's data for the same dates and filters,
 * whoever asks (Home, the findings, the digest, an AI app); each gets a copy of its own to change.
 */
export async function overview(site: Site, p: Period, f: Filters) {
  const o = await cachedReport('overview', site, p, f, () => overviewNow(site, p, f));
  return { ...o, current: { ...o.current }, previous: { ...o.previous } };
}

async function overviewNow(site: Site, p: Period, f: Filters) {
  const [current, previous, first, robots] = await Promise.all([
    totals(site, p.from, p.to, f),
    totals(site, p.prevFrom, p.prevTo, f),
    firstVisitAt(site),
    // For the whole site: a robot has no channel or country to filter by. Not known is left out, never said
    // as none.
    Object.keys(f).length
      ? undefined
      : robotsKeptOut(site.id, p.from.getTime(), p.to.getTime()).catch(
          orElse(undefined, '[stats] robots kept out', site.domain),
        ),
  ]);
  return {
    current,
    previous,
    currency: site.currency,
    first_visit_at: first,
    ...(first === undefined ? {} : { counted_before: countedBefore(first, p) }),
    ...(robots === undefined ? {} : { robot_hits_kept_out: robots }),
  };
}

/**
 * Whether the days a period is held against were all counted. A site's days before its first visit aren't
 * days with nobody.
 */
export const countedBefore = (first: number | null | undefined, p: Period): boolean =>
  first === undefined || (first !== null && first <= p.prevFrom.getTime());

async function seriesPoints(site: Site, p: Period, from: Date, to: Date, f: Filters) {
  const { where, params } = await scope(site, from, to, f);
  const tz = tzLiteral(p.tz);
  const bucket =
    p.interval === 'hour'
      ? `formatDateTime(toStartOfHour(ts, ${tz}), '%Y-%m-%d %H:00')`
      : `toString(toDate(ts, ${tz}))`;
  const rows = await query<{ bucket: string; visitors: number; pageviews: number; revenue: number }>(
    `SELECT ${bucket} AS bucket, uniqIf(visitor_id, ${OPENED_PAGE}) AS visitors, countIf(type = 'pageview') AS pageviews,
            round(${NET_REVENUE}, 2) AS revenue
     FROM ${EVENTS} WHERE ${where} GROUP BY bucket ORDER BY bucket`,
    params,
  );
  const map = new Map(rows.map((r) => [r.bucket, r]));
  return bucketKeys({ ...p, from, to }).map((k) => ({
    bucket: k,
    visitors: map.get(k)?.visitors ?? 0,
    pageviews: map.get(k)?.pageviews ?? 0,
    revenue: map.get(k)?.revenue ?? 0,
  }));
}

export interface Spike {
  bucket: string;
  /** the source that explains the jump ('Direct' for no referrer) */
  source: string;
  /** visitors from that source above its usual level in this bucket */
  extra: number;
  /** share of the bucket's visitors that came from it */
  share: number;
}

/**
 * Peaks in the visitor line, each with the source that caused it, so the chart can pin a logo on the peak. A
 * peak is a local high at least 1.6x the typical (median) bucket; the cause is the source with the biggest
 * jump over its own average, and only if it explains at least a quarter of that bucket.
 */
async function findSpikes(
  site: Site,
  p: Period,
  f: Filters,
  points: Array<{ bucket: string; visitors: number }>,
): Promise<Spike[]> {
  if (points.length < 5) return [];
  const sorted = points.map((x) => x.visitors).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const floor = Math.max(10, median * 1.6);
  const peaks = points
    .map((x, i) => ({ ...x, i }))
    .filter(
      (x) =>
        x.visitors >= floor &&
        x.visitors >= (points[x.i - 1]?.visitors ?? 0) &&
        x.visitors >= (points[x.i + 1]?.visitors ?? 0),
    )
    .sort((a, b) => b.visitors - a.visitors)
    .slice(0, 4);
  if (!peaks.length) return [];
  const { where, params } = await scope(site, p.from, p.to, f);
  const tz = tzLiteral(p.tz);
  const bucket =
    p.interval === 'hour'
      ? `formatDateTime(toStartOfHour(ts, ${tz}), '%Y-%m-%d %H:00')`
      : `toString(toDate(ts, ${tz}))`;
  params.peaks = peaks.map((x) => x.bucket);
  // One row per source: its total over the period, and its visitors in the peak hours/days only.
  const rows = await query<{ source: string; total: number; at: Array<[string, number]> }>(
    `SELECT source, sum(v) AS total, groupArrayIf((b, v), has({peaks:Array(String)}, b)) AS at
     FROM (SELECT ${bucket} AS b, source, uniq(visitor_id) AS v FROM ${EVENTS} WHERE ${where} AND ${OPENED_PAGE} GROUP BY b, source)
     GROUP BY source ORDER BY total DESC LIMIT 1000`,
    params,
  );
  const out: Spike[] = [];
  for (const pk of peaks) {
    let best: Spike | null = null;
    for (const r of rows) {
      const hit = (r.at ?? []).find((x) => x[0] === pk.bucket);
      if (!hit) continue;
      const v = Number(hit[1]);
      const usual = Number(r.total) / points.length;
      const extra = Math.round(v - usual);
      if (extra > 0 && (!best || extra > best.extra))
        best = {
          bucket: pk.bucket,
          source: r.source || 'Direct',
          extra,
          share: Math.round((v / Math.max(1, pk.visitors)) * 100),
        };
    }
    if (best && best.share >= 25) out.push(best);
  }
  return out.sort((a, b) => a.bucket.localeCompare(b.bucket));
}

export interface Buyer {
  bucket: string;
  /** when they first paid in this bucket (ms) */
  at: number;
  amount: number;
  source: string;
  country: string;
  /** their playful name ("sunny otter") */
  name: string;
  /** face seed: the same visitor gets the same face as on the live Earth's replay */
  f: string;
  /**
   * the team's own screens only (removed for share links): the visit, and the biggest payment's provider and
   * id
   */
  s?: string;
  p?: string;
  tx?: string;
}

/**
 * Who paid, and on which day (or hour): the 40 biggest, so the chart can put each buyer's face where they
 * bought.
 */
async function findBuyers(site: Site, p: Period, f: Filters): Promise<Buyer[]> {
  const { where, params } = await scope(site, p.from, p.to, f);
  const tz = tzLiteral(p.tz);
  const bucket =
    p.interval === 'hour'
      ? `formatDateTime(toStartOfHour(ts, ${tz}), '%Y-%m-%d %H:00')`
      : `toString(toDate(ts, ${tz}))`;
  const rows = await query<{
    b: string;
    v: string;
    amt: number;
    src: string;
    cc: string;
    t: number;
    sid: string;
    pv: string;
    tx: string;
  }>(
    `SELECT ${bucket} AS b, visitor_id AS v, round(sum(revenue), 2) AS amt, any(source) AS src, any(country) AS cc, toUnixTimestamp64Milli(min(ts)) AS t,
            argMax(session_id, revenue) AS sid, argMax(props['provider'], revenue) AS pv, argMax(props['tx_id'], revenue) AS tx
     FROM ${EVENTS} WHERE ${where} AND ${SALE}
     GROUP BY b, v ORDER BY amt DESC LIMIT 40`,
    params,
  );
  return rows.map((r) => ({
    bucket: r.b,
    at: Number(r.t),
    amount: Number(r.amt),
    source: r.src || 'Direct',
    country: r.cc,
    name: anonName(r.v).name,
    f: faceSeed(r.v),
    s: r.sid || undefined,
    p: r.pv || undefined,
    tx: r.tx || undefined,
  }));
}

/**
 * Visitors, pageviews and revenue per hour/day. With compare, also the period before, lined up bucket by
 * bucket.
 */
export async function timeseries(
  site: Site,
  p: Period,
  f: Filters,
  opts: { compare?: boolean; spikes?: boolean; buyers?: boolean } = {},
) {
  const [points, prev] = await Promise.all([
    seriesPoints(site, p, p.from, p.to, f),
    opts.compare ? seriesPoints(site, p, p.prevFrom, p.prevTo, f) : Promise.resolve(null),
  ]);
  const previous = prev
    ? points.map((_, i) => prev[i] ?? { bucket: '', visitors: 0, pageviews: 0, revenue: 0 })
    : undefined;
  const [spikes, buyers] = await Promise.all([
    opts.spikes ? findSpikes(site, p, f, points).catch(orElse([], '[stats] the spike marks', site.domain)) : undefined,
    opts.buyers && points.some((x) => x.revenue > 0)
      ? findBuyers(site, p, f).catch(orElse([], '[stats] the buyer marks', site.domain))
      : undefined,
  ]);
  return {
    interval: p.interval,
    points,
    ...(previous ? { previous } : {}),
    ...(spikes ? { spikes } : {}),
    ...(buyers?.length ? { buyers } : {}),
  };
}

export interface BreakdownRow {
  name: string;
  visitors: number;
  pageviews: number;
  revenue: number;
  customers: number;
  conversion_rate: number;
  /** pages only: opened, but there is no page at this address (its server says so, or it names a file) */
  missing?: true;
}

/**
 * Most rows a split gives. Asking for fewer costs the database the same, so every split is worked out at this
 * size.
 */
const MOST_ROWS = 200;

/**
 * One split (by source, country, page…): the biggest rows first. The 200 biggest are worked out once per
 * version of the site's data and shared by every card and finding that asks for the same split, each cut to
 * the rows it asked for.
 */
export async function breakdown(
  site: Site,
  p: Period,
  f: Filters,
  dim: Dimension,
  limit = 20,
): Promise<BreakdownRow[]> {
  const rows = (TOGETHER as readonly string[]).includes(dim)
    ? ((await cachedReport('splits', site, p, f, () => splitsTogether(site, p, f))).get(dim) ?? [])
    : await cachedReport(`breakdown:${dim}`, site, p, f, () => breakdownNow(site, p, f, dim));
  return rows.slice(0, Math.min(Math.max(limit, 1), MOST_ROWS)).map((r) => ({ ...r }));
}

type ComparedRow = BreakdownRow & { before: number | null };

/**
 * The same rows, each with how many came in the days it is held against. Under them, what came then and sends
 * nobody now.
 */
export async function compared(site: Site, p: Period, f: Filters, dim: Dimension, limit = 20): Promise<ComparedRow[]> {
  const [now, first] = await Promise.all([breakdown(site, p, f, dim, MOST_ROWS), firstVisitAt(site)]);
  if (!countedBefore(first, p)) return now.slice(0, Math.max(limit, 1)).map((r) => ({ ...r, before: null }));
  const then = await breakdown(site, { ...p, from: p.prevFrom, to: p.prevTo }, f, dim, MOST_ROWS);
  const was = new Map(then.map((r) => [r.name, r.visitors]));
  const here = new Set(now.map((r) => r.name));
  const gone = then
    .filter((r) => r.visitors > 0 && !here.has(r.name))
    .map((r) => ({
      name: r.name,
      visitors: 0,
      pageviews: 0,
      revenue: 0,
      customers: 0,
      conversion_rate: 0,
      before: r.visitors,
    }));
  return [...now.map((r) => ({ ...r, before: was.get(r.name) ?? 0 })), ...gone].slice(0, Math.max(limit, 1));
}

/**
 * The splits Home and the findings ask for every time. Each split read alone goes over every row of the dates
 * again; these come from one pass (GROUPING SETS), the same rows each would give alone. On a site with a
 * million page views, Home's six splits and the findings' five were eleven passes.
 */
export const TOGETHER = [
  'channel',
  'source',
  'entry_path',
  'country',
  'device',
] as const satisfies readonly SessionDim[];

/**
 * grouping(channel, source, …) for the rows of split i: every bit set but its own (the first split is the top
 * bit).
 */
export const groupingOf = (i: number, n: number = TOGETHER.length): number => 2 ** n - 1 - 2 ** (n - 1 - i);

type TogetherRow = Omit<BreakdownRow, 'name' | 'conversion_rate'> & { g: number } & Record<
    (typeof TOGETHER)[number],
    string
  >;

async function splitsTogether(site: Site, p: Period, f: Filters): Promise<Map<string, BreakdownRow[]>> {
  const { where, params } = await scope(site, p.from, p.to, f);
  params.limit = MOST_ROWS;
  const dims = TOGETHER.join(', ');
  const rows = await query<TogetherRow>(
    `SELECT grouping(${dims}) AS g, ${dims}, uniqIf(visitor_id, ${OPENED_PAGE}) AS visitors, countIf(type = 'pageview') AS pageviews,
            round(${NET_REVENUE}, 2) AS revenue, uniqIf(visitor_id, ${NEW_SALE}) AS customers
     FROM ${EVENTS} WHERE ${where}
     GROUP BY GROUPING SETS (${TOGETHER.map((d) => `(${d})`).join(', ')})
     -- As in breakdownNow: a row of nobody isn't shown, a payment from a webhook is; "revenue" here is the column.
     HAVING visitors > 0 OR countIf(type = 'revenue') > 0
     -- Rows with the same number of people in their name's order, so the list never reshuffles between loads.
     ORDER BY g, visitors DESC, ${dims} LIMIT {limit:UInt32} BY g`,
    params,
  );
  return new Map(
    TOGETHER.map((dim, i) => [
      dim,
      rows
        .filter((r) => Number(r.g) === groupingOf(i))
        .map(({ visitors, pageviews, revenue, customers, ...r }) => ({
          name: r[dim],
          visitors,
          pageviews,
          revenue,
          customers,
          conversion_rate: pct(customers, visitors),
        })),
    ]),
  );
}

async function breakdownNow(site: Site, p: Period, f: Filters, dim: Dimension): Promise<BreakdownRow[]> {
  const { where, params } = await scope(site, p.from, p.to, f);
  params.limit = MOST_ROWS;
  let rows: Array<Omit<BreakdownRow, 'conversion_rate' | 'missing'> & { errors?: number | string }>;
  if (dim === 'page') {
    rows = await query(
      // People and views straight from the page views. Money needs each visit's own list of pages, and only
      // the few visits with a payment are taken apart for it: doing it for every visit took 1.6 s on 5
      // million page views, this takes 0.2.
      `SELECT p.path AS name, p.visitors AS visitors, p.pageviews AS pageviews, p.errors AS errors, m.revenue AS revenue, m.customers AS customers
       FROM (SELECT path, uniq(visitor_id) AS visitors, count() AS pageviews, countIf(status >= 400) AS errors
             FROM ${EVENTS} WHERE ${where} AND type = 'pageview' GROUP BY path) AS p
       LEFT JOIN (SELECT pv.path AS path, round(sum(s.rev), 2) AS revenue, uniqIf(pv.visitor_id, s.rev > 0) AS customers
                  FROM (SELECT path, session_id, any(visitor_id) AS visitor_id FROM ${EVENTS}
                        WHERE ${where} AND type = 'pageview' AND session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${where} AND type = 'revenue')
                        GROUP BY path, session_id) AS pv
                  JOIN (SELECT session_id, ${NET_REVENUE} AS rev FROM ${EVENTS} WHERE ${where} AND type = 'revenue' GROUP BY session_id) AS s USING session_id
                  GROUP BY pv.path) AS m USING path
       ORDER BY p.visitors DESC, p.path LIMIT {limit:UInt32}`,
      params,
    );
  } else if (dim === 'event') {
    // People follow the one rule (counted.ts), by visit, because a row opens on the visits it happened in. An
    // event from a tab left open since yesterday, or a refund that came by webhook, was done; in no visit of
    // these dates.
    rows = await query(
      `SELECT name, uniqIf(visitor_id, session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${where} AND ${OPENED_PAGE})) AS visitors, count() AS pageviews, round(sum(revenue), 2) AS revenue,
              uniqIf(visitor_id, ${NEW_SALE}) AS customers
       FROM ${EVENTS} WHERE ${where} AND type IN ('event', 'revenue') GROUP BY name ORDER BY pageviews DESC LIMIT {limit:UInt32}`,
      params,
    );
  } else {
    if (!SESSION_DIMS.includes(dim)) throw new Error('Unknown dimension');
    rows = await query(
      `SELECT ${dim} AS name, uniqIf(visitor_id, ${OPENED_PAGE}) AS visitors, countIf(type = 'pageview') AS pageviews,
              round(${NET_REVENUE}, 2) AS revenue,
              uniqIf(visitor_id, ${NEW_SALE}) AS customers
       FROM ${EVENTS} WHERE ${where} GROUP BY ${dim}
       -- A row of nobody (only time on a page opened before these dates) isn't shown; a payment from a webhook is.
       -- (Not "revenue" here: with prefer_column_name_to_alias, that name is the column, not the sum above.)
       HAVING visitors > 0 OR countIf(type = 'revenue') > 0
       ORDER BY visitors DESC, ${dim} LIMIT {limit:UInt32}`,
      params,
    );
  }
  return rows.map(({ errors, ...r }) => {
    const missing = dim === 'page' && (Number(errors) * 2 > r.pageviews || FILE_ADDRESS.test(r.name));
    return { ...r, conversion_rate: pct(r.customers, r.visitors), ...(missing ? { missing: true as const } : {}) };
  });
}

// Human behavior

/**
 * Per-visit scores (0-100). Whether a visit counts as hesitating or stuck isn't a score threshold: it's the
 * rule in analytics/verdict.ts (UNSURE_SQL, STUCK_SQL), the same one the People list and a visit's story use.
 * Hesitation means really pausing on a button (1.5 s or more) and not clicking it. Switching tabs or moving
 * to close the page add a little doubt to the score (at most 15), but never make a visit "hesitating".
 */
export const HESITATION_SQL = 'least(100, hz * 20 + least(15, ta * 5 + ex * 10))';

const SESSION_SCORES = (where: string, extra = '') => `
  SELECT session_id, any(channel) AS channel,
    countIf(type = 'pageview') AS pv,
    sumIf(engaged_ms, type = 'engagement') AS ms,
    maxIf(scroll_pct, type = 'engagement') AS sc,
    sum(rage_clicks) AS rc, sum(dead_clicks) AS dc, sum(errors) AS er,
    sum(hesitations) AS hz, sum(tab_aways) AS ta, max(exit_intent) AS ex, sum(copies) AS cp,
    countIf(type = 'pageview' AND match(path, {keyRe:String})) AS key_pv,
    ${NET_REVENUE} AS rev,
    if(rev > 0, 100, least(100, (key_pv > 0) * 35 + (ms > 60000) * 15 + (sc >= 75) * 10 + (pv >= 3) * 15
       + least(cp, 2) * 10 + (ta > 0 AND key_pv > 0) * 15)) AS intent,
    ${HESITATION_SQL} AS hes,
    least(100, rc * 25 + dc * 15 + er * 20) AS fr${extra}
  FROM ${EVENTS} WHERE ${where} GROUP BY session_id HAVING pv > 0`;

/** What a page does for people, in one word. Needs about 20 visits; below that it is "early". */
type PageVerdict = 'sells' | 'read' | 'leave' | 'skimmed' | 'early';
const VERDICT_MIN_VISITS = 20;

function pageVerdict(
  pg: { visits: number; buyers: number; exits: number; engaged: number; avg_time_s: number; avg_scroll: number },
  all: { visits: number; buyers: number },
): PageVerdict {
  if (pg.visits < VERDICT_MIN_VISITS) return 'early';
  // Sells: visits that see it buy clearly more often than visits that don't, and not by luck.
  const restN = all.visits - pg.visits;
  const restX = Math.max(0, all.buyers - pg.buyers);
  const rate = pg.buyers / pg.visits;
  const rest = restN > 0 ? restX / restN : 0;
  if (pg.buyers >= 3 && rate >= rest * 1.5 && pDiff(pg.buyers, pg.visits, restX, restN) < 0.05) return 'sells';
  if (pg.engaged < 10) return 'early';
  // Leave: most visits end on this page, within seconds.
  if (pg.exits / pg.visits >= 0.6 && pg.avg_time_s < 15) return 'leave';
  if (pg.avg_scroll >= 70 && pg.avg_time_s >= 30) return 'read';
  return 'skimmed';
}

interface PathRow {
  path: string;
  views: number;
  rage: number;
  dead: number;
  errors: number;
  hesitations: number;
  copies: number;
  tab_aways: number;
  engaged: number;
  avg_scroll: number;
  avg_time_s: number;
  speed_samples: number;
  lcp_p75: number;
  cls_p75: number;
  inp_p75: number;
}

export function behavior(site: Site, p: Period, f: Filters) {
  return cachedReport('behavior', site, p, f, () => behaviorNow(site, p, f));
}

async function behaviorNow(site: Site, p: Period, f: Filters) {
  const { where, params } = await scope(site, p.from, p.to, f);
  params.keyRe = keyPageRe(site);
  const sig = await scope(site, p.from, p.to);

  const [perVisit, paths, elements, copies, errors, typed] = await Promise.all([
    // One pass over the visits gives the totals, the split by channel, and per page how many visits saw it,
    // bought and ended there: each visit becomes one row for its channel and one for each page it saw (it was
    // two passes).
    query<{
      kind: 'channel' | 'page';
      key: string;
      n: number;
      high_intent: number;
      hesitating: number;
      frustrated: number;
      high_intent_no_purchase: number;
      purchasers: number;
      intent_sum: number;
      fr_sum: number;
      exits: number;
    }>(
      `SELECT k.1 AS kind, k.2 AS key, count() AS n, countIf(intent >= 60) AS high_intent, countIf(${UNSURE_SQL}) AS hesitating,
              countIf(${STUCK_SQL}) AS frustrated, countIf(intent >= 60 AND rev <= 0) AS high_intent_no_purchase,
              countIf(rev > 0) AS purchasers, sum(intent) AS intent_sum, sum(fr) AS fr_sum, countIf(k.2 = last) AS exits
       FROM (${SESSION_SCORES(where, `, groupUniqArrayIf(100)(path, type = 'pageview') AS ps, argMaxIf(path, ts, type = 'pageview') AS last`)})
       ARRAY JOIN arrayConcat([('channel', toString(channel))], arrayMap(x -> ('page', x), ps)) AS k
       GROUP BY kind, key ORDER BY kind, n DESC LIMIT 300 BY kind`,
      params,
    ),
    // Every page in one pass: views, friction, how far people read, and real-visitor speed.
    query<PathRow>(
      `SELECT path, sum(pv) AS views, sum(rc) AS rage, sum(dc) AS dead, sum(er) AS errors, sum(hz) AS hesitations,
              sum(cp) AS copies, sum(ta) AS tab_aways, countIf(eng) AS engaged,
              round(avgIf(sc, eng)) AS avg_scroll, round(avgIf(ms, eng) / 1000) AS avg_time_s,
              countIf(lcp > 0) AS speed_samples, round(quantileIf(0.75)(lcp, lcp > 0)) AS lcp_p75,
              round(quantileIf(0.75)(cl, lcp > 0), 3) AS cls_p75, round(quantileIf(0.75)(inp, inp > 0)) AS inp_p75
       FROM (SELECT path, pageview_id, countIf(type = 'pageview') AS pv, countIf(type = 'engagement') > 0 AS eng,
                    sumIf(rage_clicks, type = 'engagement') AS rc, sumIf(dead_clicks, type = 'engagement') AS dc,
                    sumIf(errors, type = 'engagement') AS er, sumIf(hesitations, type = 'engagement') AS hz,
                    sumIf(copies, type = 'engagement') AS cp, sumIf(tab_aways, type = 'engagement') AS ta,
                    maxIf(scroll_pct, type = 'engagement') AS sc, sumIf(engaged_ms, type = 'engagement') AS ms,
                    maxIf(lcp_ms, type = 'engagement') AS lcp, maxIf(cls, type = 'engagement') AS cl, maxIf(inp_ms, type = 'engagement') AS inp
             FROM ${EVENTS} WHERE ${where} AND type IN ('pageview', 'engagement') GROUP BY path, pageview_id)
       GROUP BY path HAVING views > 0 ORDER BY views DESC LIMIT 500`,
      params,
    ),
    query<{
      kind: string;
      selector: string;
      label: string;
      path: string;
      count: number;
      sessions: number;
      avg_value: number;
    }>(
      `SELECT kind, selector, any(label) AS label, topK(1)(path)[1] AS path, count() AS count,
              uniq(session_id) AS sessions, round(avg(value)) AS avg_value
       FROM ${SIGNALS} WHERE ${sig.where} AND kind IN ('rage', 'dead', 'hesitate')
       GROUP BY kind, selector ORDER BY count DESC LIMIT 60`,
      sig.params,
    ),
    query<{ type: string; path: string; count: number; sessions: number }>(
      `SELECT label AS type, topK(1)(path)[1] AS path, count() AS count, uniq(session_id) AS sessions
       FROM ${SIGNALS} WHERE ${sig.where} AND kind = 'copy' GROUP BY label ORDER BY count DESC LIMIT 20`,
      sig.params,
    ),
    query<{ message: string; path: string; count: number; sessions: number }>(
      `SELECT selector AS message, topK(1)(path)[1] AS path, count() AS count, uniq(session_id) AS sessions
       FROM ${SIGNALS} WHERE ${sig.where} AND kind = 'error' GROUP BY message ORDER BY count DESC LIMIT 10`,
      sig.params,
    ),
    query<{ what: string; name: string; path: string; count: number; sessions: number }>(
      `SELECT selector AS what, any(label) AS name, path, count() AS count, uniq(session_id) AS sessions
       FROM ${SIGNALS} WHERE ${sig.where} AND kind = 'typed' GROUP BY selector, path
       ORDER BY selector = 'password' DESC, uniq(session_id) DESC, path LIMIT 10`,
      sig.params,
    ),
  ]);

  const byChannelRows = perVisit
    .filter((r) => r.kind === 'channel')
    .slice(0, 100)
    .map(({ key, n, kind: _k, exits: _x, ...r }) => ({ channel: key, sessions: n, ...r }));
  const visitsByPage = perVisit
    .filter((r) => r.kind === 'page')
    .map((r) => ({ path: r.key, visits: r.n, buyers: r.purchasers, exits: r.exits }));
  const sum = (
    k:
      | 'sessions'
      | 'high_intent'
      | 'hesitating'
      | 'frustrated'
      | 'high_intent_no_purchase'
      | 'purchasers'
      | 'intent_sum',
  ) => byChannelRows.reduce((a, r) => a + Number(r[k]), 0);
  const sessions = sum('sessions');
  const s = {
    sessions,
    high_intent: sum('high_intent'),
    hesitating: sum('hesitating'),
    frustrated: sum('frustrated'),
    high_intent_no_purchase: sum('high_intent_no_purchase'),
    purchasers: sum('purchasers'),
    avg_intent: sessions ? Math.round(sum('intent_sum') / sessions) : 0,
  };
  const top = (kind: string) => elements.filter((e) => e.kind === kind).slice(0, 8);
  const withFriction = paths.map((r) => ({
    ...r,
    friction_per_100:
      Math.round(((r.rage * 3 + r.dead * 2 + r.errors * 2 + r.hesitations) / Math.max(r.views, 1)) * 1000) / 10,
  }));
  const seen = new Map(visitsByPage.map((r) => [r.path, r]));
  const all = { visits: sessions, buyers: s.purchasers };

  return {
    scores: {
      ...s,
      high_intent_pct: pct(s.high_intent, s.sessions),
      hesitating_pct: pct(s.hesitating, s.sessions),
      frustrated_pct: pct(s.frustrated, s.sessions),
      high_intent_no_purchase_pct: pct(s.high_intent_no_purchase, s.sessions),
      /** too few visits for a percentage to mean much: one visit out of one is "100%" */
      few_visits: sessions < VERDICT_MIN_VISITS,
    },
    byChannel: byChannelRows.map((c) => ({
      channel: c.channel,
      sessions: c.sessions,
      avg_intent: c.sessions ? Math.round(c.intent_sum / c.sessions) : 0,
      avg_friction: c.sessions ? Math.round(c.fr_sum / c.sessions) : 0,
      purchasers: c.purchasers,
      conversion_rate: pct(c.purchasers, c.sessions),
    })),
    /** pages where people struggle most: 10+ views first, then any smaller page where someone did get stuck */
    pages: withFriction
      .filter((r) => r.views >= 10 || r.rage + r.dead + r.errors > 0)
      .sort((a, b) => Number(b.views >= 10) - Number(a.views >= 10) || b.friction_per_100 - a.friction_per_100)
      .slice(0, 15),
    /** the most visited pages, each with a plain verdict */
    reading: withFriction.slice(0, 12).map((r) => {
      const v = seen.get(r.path) ?? { visits: 0, buyers: 0, exits: 0 };
      const row = {
        path: r.path,
        views: r.views,
        visits: v.visits,
        buyers: v.buyers,
        exits: v.exits,
        engaged: r.engaged,
        avg_scroll: r.avg_scroll,
        avg_time_s: r.avg_time_s,
      };
      return { ...row, verdict: pageVerdict(row, all) };
    }),
    vitals: paths
      .filter((r) => r.speed_samples > 0)
      .sort((a, b) => Number(b.speed_samples >= 5) - Number(a.speed_samples >= 5) || b.lcp_p75 - a.lcp_p75)
      .slice(0, 10)
      .map((r) => ({
        path: r.path,
        lcp_p75: r.lcp_p75,
        cls_p75: r.cls_p75,
        inp_p75: r.inp_p75,
        avg_scroll: r.avg_scroll,
        avg_time_s: r.avg_time_s,
        samples: r.speed_samples,
      })),
    rage: top('rage'),
    dead: top('dead'),
    hesitate: top('hesitate'),
    copies,
    errors,
    /** what people typed, standing in a page's address: the passwords first */
    typed,
  };
}

/**
 * Who is on the site right now. Comes from the live engine (pings every 30 s, knows when a tab closes), so
 * the header, the globe and the public widget always show the same number.
 */
export async function realtime(site: Site) {
  const s = liveStats(site.id);
  return {
    visitors: s.online,
    active: s.active,
    visitors30m: s.visitors30m,
    pages: s.pages.slice(0, 5).map((p) => ({ path: p.name, visitors: p.count })),
  };
}

export async function aiCrawlers(site: Site, p: Period) {
  const { where, params } = await scope(site, p.from, p.to);
  return query<{ org: string; bot: string; purpose: string; hits: number; pages: number }>(
    `SELECT org, bot, any(purpose) AS purpose, count() AS hits, uniq(path) AS pages
     FROM ${BOT_HITS} WHERE ${where} GROUP BY org, bot ORDER BY hits DESC LIMIT 30`,
    params,
  );
}

/** Breakdown by a custom property of one event, e.g. */
export async function propBreakdown(site: Site, p: Period, f: Filters, event: string, key: string, limit = 20) {
  const { where, params } = await scope(site, p.from, p.to, f);
  params.ev = event;
  params.key = key;
  params.limit = Math.min(Math.max(limit, 1), 200);
  const rows = await query<{ value: string; count: number; visitors: number; rev: number }>(
    `SELECT props[{key:String}] AS value, count() AS count, uniqIf(visitor_id, session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${where} AND ${OPENED_PAGE})) AS visitors, round(sum(revenue), 2) AS rev
     FROM ${EVENTS} WHERE ${where} AND type IN ('event', 'revenue') AND name = {ev:String} AND mapContains(props, {key:String})
     GROUP BY value ORDER BY count DESC LIMIT {limit:UInt32}`,
    params,
  );
  return rows.map((r) => ({ name: r.value, count: r.count, visitors: r.visitors, revenue: r.rev }));
}

export async function eventProps(site: Site, p: Period, event: string) {
  const { where, params } = await scope(site, p.from, p.to);
  params.ev = event;
  const rows = await query<{ key: string; count: number }>(
    `SELECT arrayJoin(mapKeys(props)) AS key, count() AS count FROM ${EVENTS}
     WHERE ${where} AND type IN ('event', 'revenue') AND name = {ev:String} GROUP BY key ORDER BY count DESC LIMIT 30`,
    params,
  );
  return rows;
}
