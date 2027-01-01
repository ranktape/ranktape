import { db, type Site } from '../db/app';
import { OPENED_PAGE } from '../analytics/counted';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { localDateKey } from './period';
import { NET_REVENUE, SALE } from '../analytics/money';

export const AWAY_MS = 60 * 60_000;
export const SHOWN_MS = 30 * 60_000;
export const LONGEST_MS = 30 * 86_400_000;
const WRITE_GAP_MS = 60_000;

export interface Look {
  active_at: number;
  since_at: number | null;
  back_at: number | null;
}

export function nextLook(had: Look | null, now: number): Look {
  if (!had) return { active_at: now, since_at: null, back_at: null };
  if (now - had.active_at >= AWAY_MS) return { active_at: now, since_at: had.active_at, back_at: now };
  return { ...had, active_at: now };
}

export function windowOf(look: Look, now: number): { from: number; to: number; long: boolean } | null {
  if (look.since_at === null || look.back_at === null || now - look.back_at >= SHOWN_MS) return null;
  const long = look.back_at - look.since_at > LONGEST_MS;
  return { from: long ? look.back_at - LONGEST_MS : look.since_at, to: look.back_at, long };
}

export async function noteLook(userId: string, siteId: string, now = Date.now()): Promise<Look> {
  const row = await db.get<{
    active_at: number | string;
    since_at: number | string | null;
    back_at: number | string | null;
  }>('SELECT active_at, since_at, back_at FROM site_looks WHERE user_id = ? AND site_id = ?', userId, siteId);
  const had: Look | null = row
    ? {
        active_at: Number(row.active_at),
        since_at: row.since_at === null ? null : Number(row.since_at),
        back_at: row.back_at === null ? null : Number(row.back_at),
      }
    : null;
  const next = nextLook(had, now);
  if (had && next.back_at === had.back_at && now - had.active_at < WRITE_GAP_MS) return had;
  void db
    .run(
      'INSERT INTO site_looks (user_id, site_id, active_at, since_at, back_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, site_id) DO UPDATE SET active_at = excluded.active_at, since_at = excluded.since_at, back_at = excluded.back_at',
      userId,
      siteId,
      next.active_at,
      next.since_at,
      next.back_at,
    )
    .catch((e) => console.error('[away] could not note a look', (e as Error).message));
  return next;
}

interface Away {
  since: number;
  back: number;
  from_day: string;
  to_day: string;
  visitors: number;
  sales: number;
  revenue: number;
  ai: number;
  long: boolean;
}

export const AWAY_SQL = `
SELECT uniqIf(visitor_id, ${OPENED_PAGE}) AS a_visitors,
       countIf(${SALE}) AS a_sales,
       round(${NET_REVENUE}, 2) AS a_revenue,
       uniqIf(visitor_id, ${OPENED_PAGE} AND channel = 'ai_search') AS a_ai
FROM ${EVENTS}
WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
SETTINGS max_execution_time = 5`;

interface Row {
  a_visitors: number | string;
  a_sales: number | string;
  a_revenue: number | string;
  a_ai: number | string;
}
type Run = (sql: string, params: Record<string, unknown>) => Promise<Row[]>;

const kept = new Map<string, Promise<Away | null>>();

export function awayFor(
  site: Site,
  look: Look,
  now = Date.now(),
  run: Run = (sql, params) => query<Row>(sql, params),
): Promise<Away | null> {
  const w = windowOf(look, now);
  if (!w) return Promise.resolve(null);
  const key = `${site.id}|${w.from}|${w.to}`;
  const had = kept.get(key);
  if (had) return had;
  const answer = (async (): Promise<Away | null> => {
    try {
      const r = (await run(AWAY_SQL, { site: site.id, from: chTime(w.from), to: chTime(w.to) }))[0];
      const visitors = Number(r?.a_visitors ?? 0);
      const sales = Number(r?.a_sales ?? 0);
      if (!visitors && !sales) return null;
      return {
        since: w.from,
        back: w.to,
        from_day: localDateKey(new Date(w.from), site.timezone),
        to_day: localDateKey(new Date(w.to), site.timezone),
        visitors,
        sales,
        revenue: Number(r?.a_revenue ?? 0),
        ai: Number(r?.a_ai ?? 0),
        long: w.long,
      };
    } catch (e) {
      kept.delete(key);
      if (!['159', '160'].includes(String((e as { code?: unknown }).code)))
        console.error('[away]', (e as Error).message.slice(0, 200));
      return null;
    }
  })();
  if (kept.size >= 5000) kept.clear();
  kept.set(key, answer);
  return answer;
}

export function forgetAway(): void {
  kept.clear();
}
