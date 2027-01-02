import { EVENTS, chTime, query } from '../db/clickhouse';
import type { Site } from '../db/app';
import type { Period } from './period';
import { scope, type Filters } from './stats';

/**
 * "Direct" is what every analytics tool calls a visit that arrived with no trail: no site sent it and no link
 * was tagged. On its own the word explains nothing, and owners read it as a place. So it is split by the two
 * things we do know about each such visit: whether the person has been here before, and which page they
 * landed on.
 *
 *   back    They visited before (within 90 days), so they know the address. We also say where they came from the
 *           first time: a visit that Google earned two weeks ago and that returns by itself today is Google's work.
 *           Some of them never left: the site was still open in a tab, and they picked it up again after the visit
 *           had ended (the collector marks those visits "reopen"). Those are counted here and also on their own,
 *           and they are known to be returning even on a site that forgets its visitors overnight.
 *   link    New here, and a link on another website opened the page. The website hides its name, but the browser told
 *           the site's own server that there was one (packages/tracker, `hl`), so this is known, not guessed. Only on
 *           sites with the small file `ranktape reads` adds.
 *   shared  New here, and landed on a page inside the site. Nobody types "/blog/some-post": somebody sent them the
 *           link, in a chat, an email or a document, places that never say where a click came from.
 *   typed   New here, and landed on the home page: they typed the name, or tapped a plain link to it.
 *
 * One query, asked only when someone opens Direct, shared by everyone looking at the same period, and given
 * up after twelve seconds on a site too large for it (the panel then shows the pages they landed on, as
 * before).
 */

type DirectKind = 'back' | 'link' | 'shared' | 'typed';

export interface DirectGroup {
  id: DirectKind;
  visits: number;
  /** of all direct visits, 0-100 */
  share: number;
  /** back: where they came from the first time. link, shared: the pages they landed on. typed: nothing. */
  top: Array<{ name: string; visits: number }>;
  /** back only: how many of them came by themselves the first time too */
  own?: number;
  /** back only: how many of them had the site still open in a tab, and picked it up again */
  open?: number;
}

export interface DirectSplit {
  total: number;
  groups: DirectGroup[];
  /**
   * Whether this site remembers a visitor from one day to the next (the tag keeps a first-party id). When it
   * doesn't, "back" only sees someone returning the same day, and the rest of the people who return look new.
   */
  remembers: boolean;
}

const HISTORY_DAYS = 90;
const TOP = 5;

/**
 * `where` selects the direct page views of the period (site, time and the dashboard's filters). "back" needs
 * another visit that was over before this one began: a visit cut in two by the edge of the period is still
 * one visit. "open" is a tab that was already open with no earlier visit on record: not new either, and
 * readDirect counts it with "back".
 */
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
  /** "open": a tab that was already open, with no earlier visit on record. Counted with "back". */
  g_kind: DirectKind | 'open';
  g_key: string;
  g_visits: number | string;
  g_total: number | string;
  g_kept_all: number | string;
  /** of this kind, how many were a tab that was already open (older answers don't have it) */
  g_open?: number | string;
}

/** Rows from the query, turned into the groups in the order an owner reads them. */
export function readDirect(rows: Row[]): DirectSplit {
  // Someone whose tab was still open has been here before, whether or not we kept a record of the earlier
  // visit.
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
  // Only a site whose server passes the browser's word on can have this one: elsewhere, a 0 would be a claim.
  const groups = all.filter((g) => g.id !== 'link' || g.visits > 0);
  const total = groups.reduce((n, g) => n + g.visits, 0);
  for (const g of groups) g.share = total ? Math.round((g.visits / total) * 100) : 0;
  return { total, groups, remembers: Number(rows[0]?.g_kept_all ?? 0) > 0 };
}

/**
 * This reads three months of a site's history, so its answer is kept: a minute for an answer, ten for "too
 * large". However often the panel is opened, and whoever opens it, the question is asked once in that time.
 * (Other reports are worked out again whenever a visit arrives; on a busy site that would be this query twice
 * a second.)
 */
const KEEP_MS = 60_000;
const KEEP_TOO_LARGE_MS = 10 * 60_000;
const kept = new Map<string, { until: number; value: Promise<DirectSplit | null> }>();

type Run = (sql: string, params: Record<string, unknown>) => Promise<Row[]>;

/**
 * `null`: the site is too large for this question to be answered in time. The panel then shows what it showed
 * before.
 */
export function directSplit(
  site: Site,
  p: Period,
  f: Filters,
  run: Run = (sql, params) => query<Row>(sql, params),
  now = Date.now(),
): Promise<DirectSplit | null> {
  // The panel is opened on "Direct" as a source or as a channel; either way these are the visits with no
  // trail.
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
      // 159 and 160: ClickHouse gave up because it took too long. Anything else is a real fault and is
      // counted as one.
      if (!['159', '160'].includes(String((e as { code?: unknown }).code))) throw e;
      entry.until = now + KEEP_TOO_LARGE_MS;
      return null;
    }
  })();
  if (kept.size >= 2000) kept.clear();
  kept.set(key, entry);
  // A fault is never kept: the next person to ask gets a fresh try.
  entry.value.catch(() => kept.get(key) === entry && kept.delete(key));
  return entry.value;
}
