/**
 * Diagnose: which part of the site explains a change? (Step 3.) One ClickHouse query per noticed number
 * splits the day and the 28 days before it by every dimension at once (an ARRAY JOIN over the dimensions, the
 * shape MacroBase DIFF reduces to: UNION + GROUP BY). Then plain arithmetic, the way Mixpanel's root cause
 * step is documented:
 *
 *   expected(segment) = its share of the 28 days × the day's expected total
 *   contribution      = (segment's actual − expected) / (total's actual − expected)
 *
 * plus Adtributor's "surprise" (how much the segment's share itself moved) to break ties. The top segment is
 * then tested as a counterfactual by the caller: take its extra (or missing) visits away, and is the day
 * normal?
 */
import { CHANNEL_LABELS, type Channel } from '@ranktape/shared';
import { EVENTS, GSC } from '../db/clickhouse';
import { FINAL_READ } from '../gsc/fresh';
import { OPENED_PAGE } from '../analytics/counted';
import { SALE } from '../analytics/money';
import type { Metric } from './detect';

type Dim = 'channel' | 'source' | 'page' | 'country' | 'device' | 'browser' | 'engine' | 'release';

/**
 * One row of the split: the segment's count on the day and summed over the baseline days. dim 'all' is the
 * total. (The query names them n_now and n_base; data.ts maps them.)
 */
export interface SegRow {
  dim: string;
  value: string;
  now: number;
  base: number;
}

export interface Segment {
  dim: Dim;
  value: string;
  /** how people read it: "Google", "/pricing", "France" */
  label: string;
  now: number;
  expected: number;
  /** now − expected */
  delta: number;
  /** delta as a share of the whole change (1 = all of it; can pass 1 when other parts moved the other way) */
  share: number;
  /** how far the segment's own share of the site moved (Jensen–Shannon term, Adtributor) */
  surprise: number;
}

export interface Diagnosis {
  /** the segment that explains most of the change, when one explains at least half */
  top: Segment | null;
  /** the best three per dimension, same direction as the change */
  byDim: Partial<Record<Dim, Segment[]>>;
  /** release: the share of the change on the pages the recent releases touched (null without such releases) */
  release: Segment | null;
  /** every label the split saw: a sentence may name only these */
  labels: string[];
}

/** When two segments explain about as much, the more specific one says more. */
const SPECIFIC: Dim[] = ['page', 'source', 'engine', 'country', 'device', 'browser', 'channel'];

let regionNames: Intl.DisplayNames | null = null;
export function labelOf(dim: string, value: string): string {
  if (dim === 'channel') return CHANNEL_LABELS[value as Channel] ?? value;
  if (dim === 'source') return value || 'Direct';
  if (dim === 'country') {
    if (!value) return 'Unknown country';
    try {
      regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
      return regionNames.of(value) ?? value;
    } catch {
      return value;
    }
  }
  if (dim === 'device' || dim === 'browser' || dim === 'engine')
    return value ? value[0]!.toUpperCase() + value.slice(1) : 'Unknown';
  if (dim === 'release') return value === 'changed' ? 'the pages your release changed' : 'the other pages';
  return value || '/';
}

const js = (p: number, q: number) => {
  const m = (p + q) / 2;
  const t = (x: number) => (x > 0 && m > 0 ? x * Math.log(x / m) : 0);
  return 0.5 * (t(p) + t(q));
};

/**
 * Score every segment against the day's total change. `expected` is the detector's expected total for the
 * day.
 */
export function contributions(rows: SegRow[], total: { now: number; expected: number }): Diagnosis {
  const all = rows.find((r) => r.dim === 'all');
  const baseAll = all?.base ?? 0;
  const nowAll = all?.now ?? total.now;
  const change = total.now - total.expected;
  const byDim: Partial<Record<Dim, Segment[]>> = {};
  const labels = new Set<string>();
  let release: Segment | null = null;
  const scoredRows: Segment[] = [];
  for (const r of rows) {
    if (r.dim === 'all') continue;
    const dim = r.dim as Dim;
    const label = labelOf(dim, r.value);
    labels.add(label);
    const expected = baseAll > 0 ? (r.base / baseAll) * total.expected : 0;
    const delta = r.now - expected;
    const seg: Segment = {
      dim,
      value: r.value,
      label,
      now: r.now,
      expected,
      delta,
      share: change !== 0 ? delta / change : 0,
      surprise: js(baseAll > 0 ? r.base / baseAll : 0, nowAll > 0 ? r.now / nowAll : 0),
    };
    if (dim === 'release') {
      if (r.value === 'changed') release = seg;
      continue;
    }
    scoredRows.push(seg);
  }
  for (const s of scoredRows) {
    if (s.share < 0.05) continue;
    (byDim[s.dim] ??= []).push(s);
  }
  for (const d of Object.keys(byDim) as Dim[])
    byDim[d] = byDim[d]!.sort((a, b) => b.share - a.share || b.surprise - a.surprise).slice(0, 3);
  // The top: the biggest share of the change, at least half of it; among those within 10 points of the
  // biggest, the most specific dimension.
  const firsts = (Object.values(byDim).map((xs) => xs![0]!) as Segment[]).filter((s) => s.share >= 0.5);
  let top: Segment | null = null;
  if (firsts.length) {
    const best = Math.max(...firsts.map((s) => Math.min(1, s.share)));
    top = firsts
      .filter((s) => Math.min(1, s.share) >= best - 0.1)
      .sort((a, b) => SPECIFIC.indexOf(a.dim) - SPECIFIC.indexOf(b.dim))[0]!;
  }
  return { top, byDim, release, labels: [...labels] };
}

// the query

export interface SplitQuery {
  sql: string;
  params: Record<string, unknown>;
}

/**
 * The split for one number on one day: the day and the 28 local days before it, every dimension in one pass.
 * `changed` are the pages recent releases touched ('release' splits on them). Every count follows the
 * dashboard's rules: a visit is a session with a page opened that day (OPENED_PAGE), a sale is money.ts's
 * SALE.
 */
export function splitQuery(
  metric: Metric,
  w: { site: string; tz: string; day: string; from: string; to: string; fromDay: string },
  changed: string[],
): SplitQuery {
  const params = { site: w.site, tz: w.tz, day: w.day, from: w.from, to: w.to, fromDay: w.fromDay, changed };
  if (metric === 'google') {
    // Google's clicks by page, from its query rows (Google leaves out rare queries, so these add up to a
    // little less than the day's total; shares are taken within them). Final days only, each from its newest
    // read.
    const sql = `SELECT d.1 AS dim, d.2 AS value, sumIf(clicks, date = {day:Date}) AS n_now, sumIf(clicks, date != {day:Date}) AS n_base
      FROM ${GSC} FINAL
      ARRAY JOIN [('all', ''), ('page', page), ('release', if(has({changed:Array(String)}, page), 'changed', 'other'))] AS d
      WHERE site_id = {site:String} AND query != '' AND date >= {fromDay:Date} AND date <= {day:Date} AND ${FINAL_READ}
      GROUP BY dim, value
      ORDER BY dim, abs(toInt64(sumIf(clicks, date = {day:Date})) * 28 - toInt64(sumIf(clicks, date != {day:Date}))) DESC
      LIMIT 30 BY dim`;
    return { sql, params };
  }
  const dims =
    metric === 'ai'
      ? `('all', ''), ('engine', s_engine), ('source', s_source), ('page', s_page), ('country', s_country), ('device', s_device)`
      : metric === 'sales'
        ? `('all', ''), ('channel', s_channel), ('source', s_source), ('page', s_page), ('country', s_country), ('device', s_device)`
        : `('all', ''), ('channel', s_channel), ('source', s_source), ('page', s_page), ('country', s_country), ('device', s_device), ('browser', s_browser)`;
  const release =
    metric === 'sales' ? '' : `, ('release', if(has({changed:Array(String)}, s_page), 'changed', 'other'))`;
  // Visits: one row per session and local day, as the dashboard counts them. Sales: one row per sale.
  const inner =
    metric === 'sales'
      ? `SELECT toDate(ts, {tz:String}) AS s_day, channel AS s_channel, source AS s_source, entry_path AS s_page, country AS s_country, device AS s_device
         FROM ${EVENTS} WHERE site_id = {site:String} AND ${SALE} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`
      : `SELECT session_id, toDate(ts, {tz:String}) AS s_day, any(channel) AS s_channel, any(source) AS s_source, any(ai_engine) AS s_engine,
                any(entry_path) AS s_page, any(country) AS s_country, any(device) AS s_device, any(browser) AS s_browser
         FROM ${EVENTS}
         WHERE site_id = {site:String} AND ${OPENED_PAGE}${metric === 'ai' ? ` AND channel = 'ai_search'` : ''}
           AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
         GROUP BY session_id, toDate(ts, {tz:String})`;
  const sql = `SELECT d.1 AS dim, d.2 AS value, countIf(s_day = {day:Date}) AS n_now, countIf(s_day != {day:Date}) AS n_base
    FROM (${inner})
    ARRAY JOIN [${dims}${release}] AS d
    GROUP BY dim, value
    ORDER BY dim, abs(toInt64(countIf(s_day = {day:Date})) * 28 - toInt64(countIf(s_day != {day:Date}))) DESC
    LIMIT 30 BY dim`;
  return { sql, params };
}
