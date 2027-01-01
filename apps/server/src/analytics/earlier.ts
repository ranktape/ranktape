import type { Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';

export interface Earlier {
  first_seen: string;
  source: string;
  channel: string;
}

const DAY = 86_400_000;
const LOOKBACK_DAYS = 90;
const SAME_VISIT_MS = 30 * 60_000;
const GIVE_UP_S = 3;
const TOO_LARGE_MS = 10 * 60_000;
const MAX_KEPT = 50_000;

interface First {
  at: number;
  session: string;
  source: string;
  channel: string;
}
const kept = new Map<string, { from: number; first: First }>();
const tooLarge = new Map<string, number>();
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

const noTrail = (v: { channel: string; link_id?: string }) => v.channel === 'direct' && !v.link_id;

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
      for (const r of rows)
        kept.set(key(r.p_vis), {
          from: hist,
          first: { at: Number(r.p_first), session: r.p_sid, source: r.p_src, channel: r.p_chan },
        });
      if (missed.size > MAX_KEPT) missed.clear();
      for (const id of unknown) if (!kept.has(key(id))) missed.set(key(id), now + MISSED_MS);
    } catch (e) {
      if (['159', '160'].includes(String((e as { code?: unknown }).code))) tooLarge.set(site.id, now + TOO_LARGE_MS);
      else console.error('[earlier]', (e as Error).message.slice(0, 200));
    }
  }
  return visits.map((v) => {
    if (!noTrail(v)) return v;
    const had = kept.get(key(v.visitor_id));
    if (!had || had.from > hist) return v;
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
    return v.visitor_id.startsWith('a_') ? { ...v, earlier: null } : v;
  });
}

export function forgetEarlier(): void {
  kept.clear();
  tooLarge.clear();
  missed.clear();
}
