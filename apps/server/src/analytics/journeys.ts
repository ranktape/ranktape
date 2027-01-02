import type { Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import type { Period } from '../api/period';
import { scope, type Filters } from '../api/stats';

/**
 * Journeys: how people move through the site, as a flow (Sankey) and as the most common paths. Start from
 * where visits begin, or from any page ("what do people do after /pricing?"), or look backwards ("how do
 * people reach /checkout?").
 */
interface JourneyOptions {
  /** start page; empty = where visits start */
  from?: string;
  /** look backwards from `from` instead of forwards */
  backwards?: boolean;
  /** steps to follow (2–6) */
  steps?: number;
  /** pages shown per step before the rest is grouped as "(other pages)" */
  width?: number;
}

export async function journeys(site: Site, p: Period, f: Filters, o: JourneyOptions = {}) {
  const steps = Math.min(6, Math.max(2, o.steps ?? 4));
  const width = Math.min(12, Math.max(3, o.width ?? 6));
  const { where, params } = await scope(site, p.from, p.to, f);
  // Not "from": that name is the start of the date range, and reusing it silently dropped the dates.
  params.startPage = o.from ?? '';
  params.steps = steps;
  params.width = width;
  // One ordered list of pages per visit (repeat views of the same page collapsed).
  const seq = `arrayCompact(arrayMap(x -> x.2, arraySort(x -> x.1, groupArray(300)((ts, path)))))`;
  let pick: string;
  if (!o.from) pick = `arraySlice(s, 1, {steps:UInt32} + 1)`;
  else if (o.backwards)
    pick = `arrayReverse(arraySlice(s, greatest(1, indexOf(s, {startPage:String}) - {steps:UInt32}), least(indexOf(s, {startPage:String}), {steps:UInt32} + 1)))`;
  else pick = `arraySlice(s, indexOf(s, {startPage:String}), {steps:UInt32} + 1)`;
  const base = `SELECT ${pick} AS seqs FROM (SELECT session_id, ${seq} AS s FROM ${EVENTS} WHERE ${where} AND type = 'pageview' GROUP BY session_id)
                ${o.from ? 'WHERE has(s, {startPage:String})' : ''}`;

  // The busiest pages at each step keep their name; the rest become "(other pages)" inside the database, so
  // the answer stays small however many pages a site has. A page is ranked by the visits that reach it.
  const [links, paths] = await Promise.all([
    query<{ d: number; s: string; t: string; n: number }>(
      `SELECT d, if(sr <= {width:UInt32}, src, '(other pages)') AS s, if(dst = '(end)' OR dr <= {width:UInt32}, dst, '(other pages)') AS t, sum(n) AS n
       FROM (SELECT d, src, dst, n,
                    dense_rank() OVER (PARTITION BY d ORDER BY st DESC, src) AS sr,
                    dense_rank() OVER (PARTITION BY d ORDER BY if(dst = '(end)', 0, dt) DESC, dst) AS dr
             FROM (SELECT d, src, dst, n, sum(n) OVER (PARTITION BY d, src) AS st, sum(n) OVER (PARTITION BY d, dst) AS dt
                   FROM (SELECT d, seqs[d] AS src, if(d < length(seqs), seqs[d + 1], '(end)') AS dst, count() AS n
                         FROM (${base}) ARRAY JOIN range(1, least(length(seqs), {steps:UInt32}) + 1) AS d
                         GROUP BY d, src, dst)))
       GROUP BY d, s, t`,
      params,
    ).then((rows) => rows.map((r) => ({ d: Number(r.d), src: r.s, dst: r.t, n: Number(r.n) }))),
    query<{ path: string[]; visits: number }>(
      `SELECT arraySlice(seqs, 1, {steps:UInt32}) AS path, count() AS visits FROM (${base}) GROUP BY path ORDER BY visits DESC LIMIT 15`,
      params,
    ),
  ]);

  const nodeCount = new Map<string, { depth: number; page: string; visits: number }>();
  const linkSum = new Map<string, number>();
  // Every visit leaves exactly one link at the first step, so those add up to the visit count.
  let visits = 0;
  for (const l of links) {
    const src = l.src;
    const dst = l.dst;
    if (l.d === 1) visits += l.n;
    const sid = `${l.d}|${src}`;
    const tid = `${l.d + 1}|${dst}`;
    const sn = nodeCount.get(sid) ?? { depth: l.d, page: src, visits: 0 };
    sn.visits += l.n;
    nodeCount.set(sid, sn);
    if (!nodeCount.has(tid)) nodeCount.set(tid, { depth: l.d + 1, page: dst, visits: 0 });
    if (dst === '(end)' || l.d === steps) nodeCount.get(tid)!.visits += l.n;
    linkSum.set(`${sid}>${tid}`, (linkSum.get(`${sid}>${tid}`) ?? 0) + l.n);
  }
  return {
    from: o.from ?? null,
    backwards: Boolean(o.backwards),
    visits,
    nodes: [...nodeCount].map(([id, n]) => ({ id, ...n })),
    links: [...linkSum].map(([k, value]) => {
      const [source, target] = k.split('>') as [string, string];
      return { source, target, value };
    }),
    paths: o.backwards ? paths.map((r) => ({ ...r, path: [...r.path].reverse() })) : paths,
  };
}
