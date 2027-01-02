import type { Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';

/**
 * A visit with no trail says nothing about where the person was just before. But the person is often not new:
 * Google sent them last week, and today they return by themselves. So for each such visit in a list we find
 * the person's first visit in the 90 days before, and say what brought them then. "Direct" stops being a dead
 * end, one person at a time.
 *
 * One question for a whole list. What it learns is kept: a first visit stays the first visit, so a list that
 * is asked again every time someone arrives only asks about the people it hasn't met. On a site too large to
 * answer in three seconds the question is dropped for ten minutes, and the list reads as it did before.
 */

/** What first brought this person, before the visit in front of you. */
export interface Earlier {
  /** when they first came, as ClickHouse writes a time (UTC) */
  first_seen: string;
  source: string;
  channel: string;
}

const DAY = 86_400_000;
const LOOKBACK_DAYS = 90;
/** A visit that began within this long of the person's first page view is that first visit. */
const SAME_VISIT_MS = 30 * 60_000;
const GIVE_UP_S = 3;
const TOO_LARGE_MS = 10 * 60_000;
const MAX_KEPT = 50_000;

interface First {
  at: number;
  /** the visit it happened in */
  session: string;
  source: string;
  channel: string;
}
const kept = new Map<string, { from: number; first: First }>();
const tooLarge = new Map<string, number>();
/** Someone we asked about and didn't find, and until when not to ask again. */
const missed = new Map<string, number>();
const MISSED_MS = 60_000;

interface Row {
  p_vis: string;
  p_first: number | string;
  p_sid: string;
  p_src: string;
  p_chan: string;
}
export type AskEarlier = (sql: string, params: Record<string, unknown>) => Promise<Row[]>;

export const EARLIER_SQL = `
SELECT visitor_id AS p_vis, toUnixTimestamp64Milli(min(ts)) AS p_first, argMin(session_id, ts) AS p_sid, argMin(source, ts) AS p_src, argMin(channel, ts) AS p_chan
FROM ${EVENTS}
WHERE site_id = {site:String} AND ts >= {hist:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND type = 'pageview'
  AND visitor_id IN {vids:Array(String)}
GROUP BY visitor_id
SETTINGS max_execution_time = ${GIVE_UP_S}`;

export const msOf = (t: string) => Date.parse(t.replace(' ', 'T') + 'Z');

/** A visit that arrived with no trail: nothing sent it and no link of the owner's was used. */
const noTrail = (v: { channel: string; link_id?: string }) => v.channel === 'direct' && !v.link_id;

/**
 * Adds `earlier` to the visits that arrived with no trail:
 *   an object  the person had been here before this visit, and this is what first brought them
 *   null       this was their first visit (only said when the site remembers people from day to day)
 *   left out   we can't tell
 * `from` and `to` are the time the list covers. Never fails: a list is worth more than this detail.
 */
export async function withEarlier<
  T extends {
    session_id: string;
    visitor_id: string;
    channel: string;
    started: string;
    link_id?: string;
    earlier?: Earlier | null;
  },
>(
  site: Site,
  visits: T[],
  from: Date | number,
  to: Date | number,
  ask: AskEarlier = (sql, params) => query<Row>(sql, params),
  now = Date.now(),
): Promise<T[]> {
  const mine = visits.filter(noTrail);
  if (!mine.length) return visits;
  // Whole days, so every list of the same period looks equally far back and shares what was learnt.
  const hist = Math.floor(new Date(from).getTime() / DAY) * DAY - LOOKBACK_DAYS * DAY;
  const key = (visitor: string) => `${site.id}|${visitor}`;
  const unknown = [...new Set(mine.map((v) => v.visitor_id))].filter((id) => {
    const had = kept.get(key(id));
    return (!had || had.from > hist) && (missed.get(key(id)) ?? 0) <= now;
  });
  if (unknown.length && (tooLarge.get(site.id) ?? 0) <= now) {
    try {
      const rows = await ask(EARLIER_SQL, { site: site.id, hist: chTime(hist), to: chTime(to), vids: unknown });
      if (kept.size + unknown.length > MAX_KEPT) kept.clear();
      // Someone not found is not kept: their page view may still be on its way to the database (a person who
      // arrived a second ago), and "nothing" must not be what we remember about them. They are asked about
      // again in a minute.
      for (const r of rows)
        kept.set(key(r.p_vis), {
          from: hist,
          first: { at: Number(r.p_first), session: r.p_sid, source: r.p_src, channel: r.p_chan },
        });
      if (missed.size > MAX_KEPT) missed.clear();
      for (const id of unknown) if (!kept.has(key(id))) missed.set(key(id), now + MISSED_MS);
    } catch (e) {
      // 159 and 160: ClickHouse gave up because it took too long. A real fault is counted where queries are
      // counted.
      if (['159', '160'].includes(String((e as { code?: unknown }).code))) tooLarge.set(site.id, now + TOO_LARGE_MS);
      else console.error('[earlier]', (e as Error).message.slice(0, 200));
    }
  }
  return visits.map((v) => {
    if (!noTrail(v)) return v;
    const had = kept.get(key(v.visitor_id));
    if (!had || had.from > hist) return v;
    // Another visit, and one that was over before this one began: a visit cut in two is still one visit.
    if (had.first.session !== v.session_id && had.first.at < msOf(v.started) - SAME_VISIT_MS) {
      const direct = had.first.channel === 'direct' || had.first.channel === 'internal' || !had.first.source;
      return {
        ...v,
        earlier: {
          first_seen: chTime(had.first.at),
          source: direct ? 'Direct' : had.first.source,
          channel: direct ? 'direct' : had.first.channel,
        },
      };
    }
    // Their first visit. Without an id the site keeps, "first" only means "first today", which says nothing.
    return v.visitor_id.startsWith('a_') ? { ...v, earlier: null } : v;
  });
}

/** For tests: forget everything learnt. */
export function forgetEarlier(): void {
  kept.clear();
  tooLarge.clear();
  missed.clear();
}
