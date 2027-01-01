import type { Channel } from '@ranktape/shared';
import {
  DP_DAYS,
  dpOf,
  grown,
  inAll,
  nextMark,
  weekOf,
  type People,
  type Performance,
  type Way,
} from '@ranktape/engine/performance';
import type { Site } from '../db/app';
import { chTime, EVENTS, query } from '../db/clickhouse';
import { tell } from '../lib/fellback';
import { OPENED_PAGE } from './counted';

const DAY = 86_400_000;
const WEEKS = 26;
const FAR = 400 * DAY;
const MANY = 200_000;

const PAID: Channel[] = ['paid_search', 'paid_social', 'display', 'affiliate'];
const LEFT_OUT = [...PAID, 'internal' satisfies Channel];
const WAY_OF = `multiIf(c = 'organic_search', 'search', c = 'ai_search', 'ai', c IN ('direct', 'unattributed'), 'name', 'links')`;

const nobody = (): People => ({ search: 0, ai: 0, links: 0, name: 0 });

async function windows(
  site: Site,
  now: number,
  bucket: number,
  long: number,
  many: number,
  oneIn: number,
): Promise<People[]> {
  const rows = await query<{ k: number; way: Way; n: number }>(
    `SELECT k, ${WAY_OF} AS way, count() AS n FROM (
       SELECT k, visitor_id, argMin(chan, first) AS c FROM (
         SELECT visitor_id, intDiv({now:Int64} - toUnixTimestamp64Milli(ts), {bucket:Int64}) AS j, argMin(channel, ts) AS chan, min(ts) AS first
         FROM ${EVENTS}
         WHERE site_id = {site:String} AND ${OPENED_PAGE} AND channel NOT IN {out:Array(String)}
           AND ts > {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')} AND cityHash64(visitor_id) % {one:UInt32} = 0
         GROUP BY visitor_id, j
       ) ARRAY JOIN arrayFilter(x -> x >= 0 AND x < {many:Int64}, range(toInt64(j) - {long:Int64} + 1, toInt64(j) + 1)) AS k
       GROUP BY k, visitor_id
     ) GROUP BY k, way`,
    {
      site: site.id,
      now,
      bucket,
      long,
      many,
      one: oneIn,
      out: LEFT_OUT,
      from: chTime(now - bucket * (many + long - 1)),
      to: chTime(now),
    },
  );
  const out = Array.from({ length: many }, nobody);
  for (const r of rows) out[Number(r.k)]![r.way] = Number(r.n) * oneIn;
  return out;
}

async function performanceOf(site: Site, now = Date.now()): Promise<Performance> {
  const [[first], [about]] = await Promise.all([
    query<{ at: number }>(
      `SELECT toUnixTimestamp64Milli(ts) AS at FROM ${EVENTS} WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts > {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')} ORDER BY toDate(ts), ts LIMIT 1`,
      { site: site.id, from: chTime(now - FAR), to: chTime(now) },
    ),
    query<{ n: number }>(
      `SELECT uniq(visitor_id) AS n FROM ${EVENTS} WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts > {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')}`,
      {
        site: site.id,
        from: chTime(now - DP_DAYS * DAY),
        to: chTime(now),
      },
    ),
  ]);
  const old = first ? now - Number(first.at) : 0;
  const oneIn = Math.max(1, Math.ceil(Number(about?.n ?? 0) / MANY));
  const weeks = await windows(site, now, 7 * DAY, DP_DAYS / 7, WEEKS, oneIn);
  const ways = weeks[0]!;
  const people = inAll(ways);

  const half = Math.min(DP_DAYS, Math.floor(old / DAY / 14) * 7);
  const [b, a] =
    half === DP_DAYS ? [ways, weeks[DP_DAYS / 7]!] : half > 0 ? await windows(site, now, half * DAY, 1, 2, oneIn) : [];
  const line = weeks
    .map((w, k) => ({ at: now - k * 7 * DAY, people: inAll(w), dp: dpOf(inAll(w)) }))
    .filter((p, k) => k === 0 || old >= (k * 7 + DP_DAYS) * DAY)
    .reverse();
  const grew = a && b && inAll(a) > 0 ? { ...grown(a, b), days: half, from: dpOf(inAll(a)), before: inAll(a) } : null;
  const weekAgo = old >= (7 + DP_DAYS) * DAY ? inAll(weeks[1]!) : 0;
  return {
    dp: dpOf(people),
    people,
    ways,
    days: Math.min(DP_DAYS, Math.ceil(old / DAY)),
    next: nextMark(people),
    grown: grew,
    week: weekAgo
      ? { days: 7, ...weekOf(weekAgo, people) }
      : grew && { days: grew.days, from: grew.from, points: grew.points, sure: grew.sure },
    line: line.length > 1 ? line : [],
  };
}

const KEEP_MS = 5 * 60_000;
const MOST_KEPT = 2_000;
const kept = new Map<string, { at: number; value: Promise<Performance> }>();

export function performance(site: Site, now = Date.now()): Promise<Performance> {
  const hit = kept.get(site.id);
  if (hit && now - hit.at < KEEP_MS) return hit.value;
  const value = performanceOf(site, now);
  kept.delete(site.id);
  kept.set(site.id, { at: now, value });
  value.catch(() => kept.get(site.id)?.value === value && kept.delete(site.id));
  if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value!);
  return value;
}

const last = new Map<string, Performance>();
export async function performanceForAll(site: Site, now = Date.now()): Promise<Performance | null> {
  try {
    const p = await performance(site, now);
    last.delete(site.id);
    last.set(site.id, p);
    if (last.size > MOST_KEPT) last.delete(last.keys().next().value!);
    return p;
  } catch (e) {
    tell('[performance] the badge', site.domain, e);
    return last.get(site.id) ?? null;
  }
}
