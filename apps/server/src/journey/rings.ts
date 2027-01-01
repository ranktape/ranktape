import type { Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { SALE } from '../analytics/money';
import { firstVisitAt, tzLiteral, windowScope, windowTotals, type Span } from '../api/stats';
import { localMidnight, localNow } from '../api/period';
import { listDeploys } from '../grow/deploys';
import { changeResults, groupByDay } from '../grow/results';
import { orElse } from '../lib/fellback';

export const MAX_RINGS = 24;
const MAX_NOTCHES = 12;

interface MonthSpan extends Span {
  month: string;
  first: string;
  last: string;
  days: number;
  fromDay: number;
  toDay: number;
}

export function monthSpans(firstVisit: number, now: number, tz: string, max = MAX_RINGS): MonthSpan[] {
  const start = localNow(new Date(Math.min(firstVisit, now)), tz);
  const today = localNow(new Date(now), tz);
  const count = Math.min(max, (today.y - start.y) * 12 + (today.m - start.m) + 1);
  const out: MonthSpan[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const at = new Date(Date.UTC(today.y, today.m - 1 - i, 1));
    const y = at.getUTCFullYear();
    const m = at.getUTCMonth() + 1;
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const from = localMidnight(y, m, 1, tz);
    const end = localMidnight(y, m + 1, 1, tz);
    const isNow = i === 0;
    const isFirst = y === start.y && m === start.m;
    const month = `${y}-${String(m).padStart(2, '0')}`;
    out.push({
      month,
      from,
      to: isNow ? new Date(now) : end,
      first: `${month}-01`,
      last: `${month}-${String(days).padStart(2, '0')}`,
      days,
      fromDay: isFirst ? start.d : 1,
      toDay: isNow ? today.d : days,
    });
  }
  return out;
}

type SourceGroup = 'search' | 'ai' | 'social' | 'direct' | 'other';

export interface Ring {
  month: string;
  first: string;
  last: string;
  days: number;
  fromDay: number;
  toDay: number;
  people: number;
  visits: number;
  sales: number;
  revenue: number;
  sources: Record<SourceGroup, number>;
  releases: Array<{ day: number; what: string; said: string | null }>;
  saleDays: Array<{ day: number; n: number }>;
}

export interface Rings {
  currency: string;
  firstVisit: number | null;
  rings: Ring[];
}

const GROUP = `multiIf(channel = 'organic_search', 'search', channel = 'ai_search', 'ai', channel IN ('organic_social', 'paid_social'), 'social', channel = 'direct', 'direct', 'other')`;

export async function growthRings(site: Site, now = Date.now()): Promise<Rings> {
  const tz = site.timezone || 'UTC';
  const first = await firstVisitAt(site);
  if (first === undefined) throw new Error("can't tell when the first visit was");
  if (first === null) return { currency: site.currency, firstVisit: null, rings: [] };
  const spans = monthSpans(first, now, tz);
  const { where, params, w } = await windowScope(site, spans);
  const day = `toDayOfMonth(ts, ${tzLiteral(tz)})`;
  const [totals, sources, sales, deploys, results] = await Promise.all([
    windowTotals(site, spans),
    query<{ i: number; g: SourceGroup; n: number }>(
      `SELECT i, g, count() AS n FROM (SELECT ${w} AS i, ${GROUP} AS g, session_id FROM ${EVENTS} WHERE ${where} AND ${OPENED_PAGE} GROUP BY i, g, session_id) GROUP BY i, g`,
      params,
    ),
    query<{ i: number; dd: number; n: number }>(
      `SELECT ${w} AS i, ${day} AS dd, count() AS n FROM ${EVENTS} WHERE ${where} AND ${SALE} GROUP BY i, dd`,
      params,
    ),
    listDeploys(site.id, 2000),
    changeResults(site, now).catch(orElse([], '[rings] release results', site.domain)),
  ]);
  const said = new Map<string, string>();
  for (const r of results) {
    const done = r.checkpoints.filter((c) => c.verdict !== 'too_early').at(-1);
    if (done) said.set(r.day, done.said);
  }
  const releaseDays = groupByDay(
    deploys.filter((d) => d.at >= spans[0]!.from.getTime() && d.at < now),
    tz,
  );
  return {
    currency: site.currency,
    firstVisit: first,
    rings: spans.map((s, i) => {
      const t = totals[i]!;
      const src: Record<SourceGroup, number> = { search: 0, ai: 0, social: 0, direct: 0, other: 0 };
      for (const r of sources) if (Number(r.i) === i) src[r.g] += Number(r.n);
      return {
        month: s.month,
        first: s.first,
        last: s.last,
        days: s.days,
        fromDay: s.fromDay,
        toDay: s.toDay,
        people: t.visitors,
        visits: t.sessions,
        sales: t.orders,
        revenue: t.revenue,
        sources: src,
        releases: releaseDays
          .filter((r) => r.day.startsWith(`${s.month}-`))
          .slice(-MAX_NOTCHES)
          .map((r) => ({
            day: Number(r.day.slice(8, 10)),
            what: r.what.filter(Boolean).join(' · ') || 'A release',
            said: said.get(r.day) ?? null,
          })),
        saleDays: sales
          .filter((r) => Number(r.i) === i)
          .map((r) => ({ day: Number(r.dd), n: Number(r.n) }))
          .sort((a, b) => a.day - b.day),
      };
    }),
  };
}
