import { EVENTS, chTime, query } from '../db/clickhouse';
import type { Site } from '../db/app';
import type { Period } from './period';
import { scope, type Filters } from './stats';

type DirectKind = 'back' | 'link' | 'shared' | 'typed';

export interface DirectGroup {
  id: DirectKind;
  visits: number;
  share: number;
  top: Array<{ name: string; visits: number }>;
  own?: number;
  open?: number;
}

export interface DirectSplit {
  total: number;
  groups: DirectGroup[];
  remembers: boolean;
}

const HISTORY_DAYS = 90;
const TOP = 5;

export function directSql(where: string): string {
  return `
WITH d AS (
  SELECT session_id AS d_sid, any(visitor_id) AS d_vis, any(entry_path) AS d_entry, min(ts) AS d_start, max(via = 'reopen') AS d_open, max(via = 'sent') AS d_sent
  FROM ${EVENTS}
  WHERE ${where} AND channel = 'direct' AND type = 'pageview'
  GROUP BY session_id
),
h AS (
  SELECT visitor_id AS h_vis, min(ts) AS h_first, argMin(session_id, ts) AS h_sid, argMin(source, ts) AS h_src, argMin(channel, ts) AS h_chan
  FROM ${EVENTS}
  WHERE site_id = {site:String} AND ts >= {hist:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND type = 'pageview'
    AND visitor_id IN (SELECT d_vis FROM d)
  GROUP BY visitor_id
)
SELECT g_kind, g_key, g_visits, sum(g_visits) OVER (PARTITION BY g_kind) AS g_total, sum(g_kept) OVER () AS g_kept_all, sum(g_reopened) OVER (PARTITION BY g_kind) AS g_open
FROM (
  SELECT g_kind, g_key, count() AS g_visits, sum(g_keep) AS g_kept, sum(g_re) AS g_reopened FROM (
    SELECT
      multiIf(h.h_sid != d.d_sid AND h.h_first < d.d_start - INTERVAL 30 MINUTE, 'back', d.d_open, 'open', d.d_sent, 'link', d.d_entry = '/', 'typed', 'shared') AS g_kind,
      multiIf(g_kind = 'back', if(h.h_chan IN ('direct', 'internal'), '', h.h_src), g_kind IN ('link', 'shared'), d.d_entry, '') AS g_key,
      startsWith(d.d_vis, 'a_') AS g_keep,
      d.d_open AS g_re
    FROM d INNER JOIN h ON h.h_vis = d.d_vis
  ) GROUP BY g_kind, g_key
)
ORDER BY g_key = '' DESC, g_visits DESC, g_key LIMIT ${TOP + 1} BY g_kind
SETTINGS max_execution_time = 12`;
}

interface Row {
  g_kind: DirectKind | 'open';
  g_key: string;
  g_visits: number | string;
  g_total: number | string;
  g_kept_all: number | string;
  g_open?: number | string;
}

export function readDirect(rows: Row[]): DirectSplit {
  const stillOpen = Number(rows.find((r) => r.g_kind === 'open')?.g_total ?? 0);
  const all: DirectGroup[] = (['back', 'link', 'shared', 'typed'] as const).map((id) => {
    const mine = rows.filter((r) => r.g_kind === id);
    const visits = Number(mine[0]?.g_total ?? 0) + (id === 'back' ? stillOpen : 0);
    const top = mine
      .filter((r) => r.g_key !== '')
      .map((r) => ({ name: r.g_key, visits: Number(r.g_visits) }))
      .slice(0, TOP);
    if (id !== 'back') return { id, visits, share: 0, top };
    const own = Number(mine.find((r) => r.g_key === '')?.g_visits ?? 0);
    return { id, visits, share: 0, top, own, open: Number(mine[0]?.g_open ?? 0) + stillOpen };
  });
  const groups = all.filter((g) => g.id !== 'link' || g.visits > 0);
  const total = groups.reduce((n, g) => n + g.visits, 0);
  for (const g of groups) g.share = total ? Math.round((g.visits / total) * 100) : 0;
  return { total, groups, remembers: Number(rows[0]?.g_kept_all ?? 0) > 0 };
}

const KEEP_MS = 60_000;
const KEEP_TOO_LARGE_MS = 10 * 60_000;
const kept = new Map<string, { until: number; value: Promise<DirectSplit | null> }>();

type Run = (sql: string, params: Record<string, unknown>) => Promise<Row[]>;

export function directSplit(
  site: Site,
  p: Period,
  f: Filters,
  run: Run = (sql, params) => query<Row>(sql, params),
  now = Date.now(),
): Promise<DirectSplit | null> {
  const { source: _source, channel: _channel, ...rest } = f;
  const key = `${site.id}|${p.from.getTime()}|${p.key === 'custom' ? p.to.getTime() : p.key}|${JSON.stringify(Object.entries(rest).sort())}`;
  const had = kept.get(key);
  if (had && had.until > now) return had.value;
  const entry = { until: now + KEEP_MS, value: Promise.resolve<DirectSplit | null>(null) };
  entry.value = (async () => {
    const { where, params } = await scope(site, p.from, p.to, rest);
    params.hist = chTime(new Date(p.from.getTime() - HISTORY_DAYS * 86_400_000));
    try {
      return readDirect(await run(directSql(where), params));
    } catch (e) {
      if (!['159', '160'].includes(String((e as { code?: unknown }).code))) throw e;
      entry.until = now + KEEP_TOO_LARGE_MS;
      return null;
    }
  })();
  if (kept.size >= 2000) kept.clear();
  kept.set(key, entry);
  entry.value.catch(() => kept.get(key) === entry && kept.delete(key));
  return entry.value;
}
