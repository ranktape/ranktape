import { CHANNEL_LABELS, type Channel } from '@ranktape/shared';
import { EVENTS, GSC } from '../db/clickhouse';
import { FINAL_READ } from '../gsc/fresh';
import { OPENED_PAGE } from '../analytics/counted';
import { SALE } from '../analytics/money';
import type { Metric } from './detect';

type Dim = 'channel' | 'source' | 'page' | 'country' | 'device' | 'browser' | 'engine' | 'release';

export interface SegRow {
  dim: string;
  value: string;
  now: number;
  base: number;
}

export interface Segment {
  dim: Dim;
  value: string;
  label: string;
  now: number;
  expected: number;
  delta: number;
  share: number;
  surprise: number;
}

export interface Diagnosis {
  top: Segment | null;
  byDim: Partial<Record<Dim, Segment[]>>;
  release: Segment | null;
  labels: string[];
}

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

export interface SplitQuery {
  sql: string;
  params: Record<string, unknown>;
}

export function splitQuery(
  metric: Metric,
  w: { site: string; tz: string; day: string; from: string; to: string; fromDay: string },
  changed: string[],
): SplitQuery {
  const params = { site: w.site, tz: w.tz, day: w.day, from: w.from, to: w.to, fromDay: w.fromDay, changed };
  if (metric === 'google') {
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
