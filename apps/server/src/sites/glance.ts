import { needsOf, type Glance, type GlanceReport } from '@ranktape/shared/src/glance';
import { OPENED_PAGE } from '../analytics/counted';
import { NET_REVENUE } from '../analytics/money';
import { config } from '../config';
import { db, type Site } from '../db/app';
import { chTime, EVENTS, GSC, query } from '../db/clickhouse';
import { addDays } from '../gsc/fresh';
import { stats as liveStats } from '../live/live';
import { newReplies, reportPeriods, type ReportRow } from '../reports/client';

const DAYS = 30;
const DAY = 86_400_000;
const WEEKS4 = 28;

const DAILY_SQL = `
SELECT site_id, toString(toDate(ts)) AS w_day, uniqIf(visitor_id, ${OPENED_PAGE}) AS v
FROM ${EVENTS} WHERE site_id IN {ids:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')} GROUP BY site_id, w_day`;

const TOTAL_SQL = `
SELECT site_id, uniqIf(visitor_id, ${OPENED_PAGE}) AS v, round(${NET_REVENUE}, 2) AS rev, toUnixTimestamp64Milli(maxIf(ts, type != 'revenue')) AS seen_ms
FROM ${EVENTS} WHERE site_id IN {ids:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')} GROUP BY site_id`;

const BEFORE_SQL = `
SELECT site_id, uniqIf(visitor_id, ${OPENED_PAGE}) AS v
FROM ${EVENTS} WHERE site_id IN {ids:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} GROUP BY site_id`;

const GOOGLE_SQL = `
SELECT site_id, toString(date) AS w_day, sum(clicks) AS w_clicks
FROM ${GSC} FINAL WHERE site_id IN {ids:Array(String)} AND query = '' AND page = '' AND final = 1 AND date >= {from:Date} GROUP BY site_id, w_day`;

type Row = Pick<
  ReportRow,
  | 'id'
  | 'site_id'
  | 'token'
  | 'period'
  | 'words'
  | 'replies'
  | 'made_at'
  | 'sent_at'
  | 'opens'
  | 'last_open_at'
  | 'read_at'
>;

function googleOf(days: Map<string, number> | undefined): Glance['google'] {
  if (!days?.size) return null;
  const to = [...days.keys()].sort().at(-1)!;
  const sum = (end: string) =>
    Array.from({ length: WEEKS4 }, (_, i) => days.get(addDays(end, -i)) ?? 0).reduce((a, b) => a + b, 0);
  return { clicks: sum(to), before: sum(addDays(to, -WEEKS4)), to };
}

export async function glanceOf(sites: Site[], now = Date.now()): Promise<Glance[]> {
  if (!sites.length) return [];
  const ids = sites.map((s) => s.id);
  const today = new Date(now);
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (DAYS - 1));
  const keys = Array.from({ length: DAYS }, (_, i) => new Date(start + i * DAY).toISOString().slice(0, 10));
  const params = { ids, from: chTime(start) };
  const [daily, totals, before, google, rows, all, paused] = await Promise.all([
    query<{ site_id: string; w_day: string; v: number }>(DAILY_SQL, params),
    query<{ site_id: string; v: number; rev: number; seen_ms: number | string }>(TOTAL_SQL, params),
    query<{ site_id: string; v: number }>(BEFORE_SQL, {
      ids,
      from: chTime(start - DAYS * DAY),
      to: chTime(now - DAYS * DAY),
    }),
    query<{ site_id: string; w_day: string; w_clicks: number }>(GOOGLE_SQL, {
      ids,
      from: new Date(now - 90 * DAY).toISOString().slice(0, 10),
    }),
    db.all<Row>(
      'SELECT id, site_id, token, period, words, replies, made_at, sent_at, opens, last_open_at, read_at FROM client_reports WHERE site_id = ANY(?::text[]) ORDER BY made_at DESC',
      ids,
    ),
    Promise.all(sites.map((s) => true)),
    Promise.all(sites.map((s) => false)),
  ]);
  const byDay = new Map(daily.map((r) => [`${r.site_id}|${r.w_day}`, Number(r.v)]));
  const byTotal = new Map(totals.map((r) => [r.site_id, r]));
  const byBefore = new Map(before.map((r) => [r.site_id, Number(r.v)]));
  const byGoogle = new Map<string, Map<string, number>>();
  for (const r of google)
    byGoogle.set(r.site_id, (byGoogle.get(r.site_id) ?? new Map<string, number>()).set(r.w_day, Number(r.w_clicks)));
  const byReport = new Map<string, Row[]>();
  for (const r of rows) byReport.set(r.site_id, [...(byReport.get(r.site_id) ?? []), r]);
  return sites.map((s, i) => {
    const mine = byReport.get(s.id) ?? [];
    const month = reportPeriods(s, now)[0]!;
    const r = mine.find((x) => x.period === month) ?? mine[0] ?? null;
    const news = mine.map((x) => newReplies(x));
    const fresh = { yes: news.reduce((a, n) => a + n.yes, 0), said: news.flatMap((n) => n.says) };
    const report: GlanceReport | null = r && {
      id: r.id,
      period: r.period,
      link: `${config.appUrl}/r/${r.token}`,
      made_at: Number(r.made_at),
      sent_at: r.sent_at === null ? null : Number(r.sent_at),
      opens: Number(r.opens),
      last_open_at: r.last_open_at === null ? null : Number(r.last_open_at),
      yes: newReplies({ ...r, read_at: null }).yes,
      unread: fresh.yes + fresh.said.length,
    };
    const g = {
      id: s.id,
      visitors: Number(byTotal.get(s.id)?.v ?? 0),
      visitors_before: byBefore.get(s.id) ?? 0,
      revenue: all[i] ? Number(byTotal.get(s.id)?.rev ?? 0) : 0,
      online: liveStats(s.id).online,
      last_visit_at: Number(byTotal.get(s.id)?.seen_ms) || null,
      days: keys.map((k) => byDay.get(`${s.id}|${k}`) ?? 0),
      google: googleOf(byGoogle.get(s.id)),
      report,
      month,
      month_made: mine.some((x) => x.period === month),
      paused: paused[i]!,
    };
    return {
      ...g,
      needs: g.paused
        ? []
        : needsOf(
            {
              ...g,
              sent_before: mine.some((x) => x.sent_at !== null),
              said: fresh.said.at(-1)?.text ?? null,
              new_yes: fresh.yes,
              created_at: s.created_at,
            },
            now,
          ),
    };
  });
}
