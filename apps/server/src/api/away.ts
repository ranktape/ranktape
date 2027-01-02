import { db, type Site } from '../db/app';
import { OPENED_PAGE } from '../analytics/counted';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { localDateKey } from './period';
import { NET_REVENUE, SALE } from '../analytics/money';

/**
 * "Since you last looked": what happened on the site while its owner was away. Coming back to a dashboard
 * that says "42 visitors, 1 sale, 3 sent by AI since Friday" is the reason to come back at all; the same
 * numbers buried in a 30-day chart are not.
 *
 * Each person has one small record per website: when they last looked, and the window they were told about
 * when they last came back. A look more than an hour after the one before is "coming back". What they are
 * told then stays the same for the next half hour (a reload doesn't change it), and after that the line is
 * gone until they are away again. Only a signed-in person has a record: not a share link, not an AI, not a
 * key.
 */

/** A look this long after the one before is coming back. */
export const AWAY_MS = 60 * 60_000;
/** How long after coming back the line is still shown. */
export const SHOWN_MS = 30 * 60_000;
/** Someone away for months is told about the last 30 days. */
export const LONGEST_MS = 30 * 86_400_000;
/** Looks this close together are written down once. */
const WRITE_GAP_MS = 60_000;

export interface Look {
  /** the last time they looked */
  active_at: number;
  /**
   * the window they were told about when they last came back: from their look before it, to the moment they
   * came back
   */
  since_at: number | null;
  back_at: number | null;
}

/** What the record becomes when the person looks at `now`. */
export function nextLook(had: Look | null, now: number): Look {
  // The first look ever: there is no "before" to compare with.
  if (!had) return { active_at: now, since_at: null, back_at: null };
  if (now - had.active_at >= AWAY_MS) return { active_at: now, since_at: had.active_at, back_at: now };
  // Still here: what they were told when they came back stays what it was.
  return { ...had, active_at: now };
}

/** The window to tell them about right now, if any. */
export function windowOf(look: Look, now: number): { from: number; to: number; long: boolean } | null {
  if (look.since_at === null || look.back_at === null || now - look.back_at >= SHOWN_MS) return null;
  const long = look.back_at - look.since_at > LONGEST_MS;
  return { from: long ? look.back_at - LONGEST_MS : look.since_at, to: look.back_at, long };
}

/** Notes that this person looked at this website now, and says what their record is after it. */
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
  // A page reloaded a few times in a minute is one look.
  if (had && next.back_at === had.back_at && now - had.active_at < WRITE_GAP_MS) return had;
  // Written down without making the Overview wait for it: the answer is already known. If the write is lost,
  // the next look is worked out from the older record, and at worst the same line is shown once more.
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
  /** when they last looked before coming back, and when they came back (ms) */
  since: number;
  back: number;
  /** the same two moments as days in the site's time zone, for opening those days */
  from_day: string;
  to_day: string;
  visitors: number;
  sales: number;
  revenue: number;
  /** visitors an AI assistant sent */
  ai: number;
  /** they were away longer than 30 days: these are the last 30 */
  long: boolean;
}

/** Counted the way the dashboard's own numbers are (api/stats.ts), so the line and the page never disagree. */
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

/** The numbers of a window never change once it is over, so they are worked out once. */
const kept = new Map<string, Promise<Away | null>>();

/**
 * What to tell this person now. `null`: nothing (their first look, they weren't away, nothing happened, or
 * the site is too large to count in time). Never fails: the dashboard is worth more than this line.
 */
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
      // Too large to count in time, or a fault (counted where queries are counted): no line this time, and
      // the next look asks again.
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

/** For tests. */
export function forgetAway(): void {
  kept.clear();
}
