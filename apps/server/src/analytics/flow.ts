import type { Site } from '../db/app';
import { OPENED_PAGE } from './counted';
import { EVENTS, query } from '../db/clickhouse';
import type { Period } from '../api/period';
import { scope, tzLiteral, type Filters } from '../api/stats';

/**
 * The traffic river: where visits come from → the page they land on → how the visit ended. `ends` skips the
 * page (source → ending), which is what the dashboard draws. Every visit is counted once. Endings: "Bought"
 * (any revenue), "Looked around" (more than one page or any action), "Left" (one page, nothing else). Small
 * sources and pages fold into "Other" so it stays readable.
 */
export type Outcome = 'Bought' | 'Looked around' | 'Left';
export interface FlowData {
  visits: number;
  revenue: number;
  sources: Array<{ name: string; visits: number; revenue: number }>;
  pages: Array<{ name: string; visits: number; revenue: number }>;
  outcomes: Array<{ name: Outcome; visits: number; revenue: number }>;
  /** source → page */
  in: Array<{ source: string; page: string; visits: number; revenue: number }>;
  /** page → outcome */
  out: Array<{ page: string; outcome: Outcome; visits: number; revenue: number }>;
  /** source → outcome */
  ends: Array<{ source: string; outcome: Outcome; visits: number; revenue: number }>;
}

const OTHER = 'Other';

export async function flow(site: Site, p: Period, f: Filters, width = 6): Promise<FlowData> {
  const w = Math.min(10, Math.max(3, width));
  const { where, params } = await scope(site, p.from, p.to, f);
  params.w = w;
  // Small sources and pages fold into "Other" inside the database, so the answer stays small on big sites.
  // Leaving through a link to another site is not "looking around".
  const rows = await query<FlowRow>(
    `SELECT if(sr <= {w:UInt32}, src, '${OTHER}') AS source, if(pr <= {w:UInt32}, pg, '${OTHER}') AS page, outcome, sum(n) AS visits, sum(r) AS revenue
     FROM (SELECT src, pg, outcome, n, r,
                  dense_rank() OVER (ORDER BY st DESC, src) AS sr,
                  dense_rank() OVER (ORDER BY pt DESC, pg) AS pr
           FROM (SELECT src, pg, outcome, n, r, sum(n) OVER (PARTITION BY src) AS st, sum(n) OVER (PARTITION BY pg) AS pt
                 FROM (SELECT src, pg, outcome, count() AS n, sum(rev) AS r FROM (
                         SELECT session_id,
                                if(argMin(source, ts) = '', 'Direct', argMin(source, ts)) AS src,
                                argMinIf(path, ts, type = 'pageview') AS pg,
                                sum(revenue) AS rev,
                                multiIf(rev > 0, 'Bought', countIf(type = 'pageview') > 1 OR countIf(type = 'event' AND NOT startsWith(name, 'Outbound')) > 0, 'Looked around', 'Left') AS outcome
                         FROM ${EVENTS} WHERE ${where}
                         GROUP BY session_id
                         HAVING pg != ''
                       ) GROUP BY src, pg, outcome)))
     GROUP BY source, page, outcome`,
    params,
  );
  return flowFrom(rows);
}

type FlowRow = { source: string; page: string; outcome: Outcome; visits: number; revenue: number };

/**
 * The rows, shaped for the picture. The database sends rows in no set order, so equal numbers are put in
 * order by name: the same data always draws the same picture.
 */
export function flowFrom(rows: FlowRow[]): FlowData {
  const add = <K extends string>(m: Map<K, { visits: number; revenue: number }>, k: K, v: number, r: number) => {
    const t = m.get(k) ?? { visits: 0, revenue: 0 };
    t.visits += v;
    t.revenue += r;
    m.set(k, t);
  };
  const S = new Map<string, { visits: number; revenue: number }>();
  const P = new Map<string, { visits: number; revenue: number }>();
  const O = new Map<Outcome, { visits: number; revenue: number }>();
  const IN = new Map<string, { visits: number; revenue: number }>();
  const OUT = new Map<string, { visits: number; revenue: number }>();
  const END = new Map<string, { visits: number; revenue: number }>();
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...rows].sort(
    (a, b) => byName(a.source, b.source) || byName(a.page, b.page) || byName(a.outcome, b.outcome),
  );
  for (const r of sorted) {
    const v = Number(r.visits);
    const rev = Number(r.revenue);
    add(S, r.source, v, rev);
    add(P, r.page, v, rev);
    add(O, r.outcome, v, rev);
    add(IN, `${r.source}\u0000${r.page}`, v, rev);
    add(OUT, `${r.page}\u0000${r.outcome}`, v, rev);
    add(END, `${r.source}\u0000${r.outcome}`, v, rev);
  }
  const list = <K extends string>(m: Map<K, { visits: number; revenue: number }>) =>
    [...m]
      .map(([name, t]) => ({ name, ...t }))
      .sort((a, b) => (a.name === OTHER ? 1 : b.name === OTHER ? -1 : b.visits - a.visits || byName(a.name, b.name)));
  const ORDER: Outcome[] = ['Bought', 'Looked around', 'Left'];
  return {
    visits: [...O.values()].reduce((a, b) => a + b.visits, 0),
    revenue: [...O.values()].reduce((a, b) => a + b.revenue, 0),
    sources: list(S),
    pages: list(P),
    outcomes: ORDER.filter((o) => O.has(o)).map((o) => ({ name: o, ...O.get(o)! })),
    in: [...IN].map(([k, t]) => {
      const [source, page] = k.split('\u0000') as [string, string];
      return { source, page, ...t };
    }),
    out: [...OUT].map(([k, t]) => {
      const [page, outcome] = k.split('\u0000') as [string, Outcome];
      return { page, outcome, ...t };
    }),
    ends: [...END].map(([k, t]) => {
      const [source, outcome] = k.split('\u0000') as [string, Outcome];
      return { source, outcome, ...t };
    }),
  };
}

/** When people come: visits by weekday (1 = Monday) and hour, in the site's time zone. */
export async function rhythm(
  site: Site,
  p: Period,
  f: Filters,
): Promise<{ tz: string; cells: Array<{ d: number; h: number; visits: number; revenue: number }> }> {
  const { where, params } = await scope(site, p.from, p.to, f);
  const tz = tzLiteral(p.tz);
  const cells = await query<{ d: number; h: number; visits: number; revenue: number }>(
    // Visits are the ones with a page in these dates (analytics/counted.ts); a payment with no visit still
    // adds its money.
    `SELECT toDayOfWeek(t, 0, ${tz}) AS d, toHour(t, ${tz}) AS h, countIf(pv > 0) AS visits, sum(rev) AS revenue FROM (
       SELECT session_id, min(ts) AS t, sum(revenue) AS rev, countIf(${OPENED_PAGE}) AS pv FROM ${EVENTS} WHERE ${where} GROUP BY session_id
     ) GROUP BY d, h`,
    params,
  );
  return {
    tz: p.tz,
    cells: cells.map((c) => ({ d: Number(c.d), h: Number(c.h), visits: Number(c.visits), revenue: Number(c.revenue) })),
  };
}
