import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, query } from '../db/clickhouse';
import { cachedReport, scope } from '../api/stats';
import type { Period } from '../api/period';
import {
  findHidden,
  readerApp,
  type Hidden,
  type HiddenDirect,
  type HiddenLanding,
  type HiddenRead,
} from '@ranktape/shared';
import { OPENED_PAGE } from './counted';

/**
 * People an AI sent whose visit names nobody, from the site's own rows. How it works:
 * packages/shared/src/hidden.ts.
 */

const MOST_READS = 20_000;
const MOST_LANDINGS = 100_000;

/**
 * The hidden AI visits of a site in some dates, worked out once for the AI screen, the Sources ring and the
 * findings.
 */
export const hiddenAi = (site: Site, p: Period): Promise<Hidden & { since: number }> =>
  cachedReport('hidden', site, p, {}, () => hiddenNow(site, p));

async function hiddenNow(site: Site, p: Period): Promise<Hidden & { since: number }> {
  const { where, params } = await scope(site, p.from, p.to);
  const LIVE = "purpose = 'user_fetch' AND verified != 2 AND status < 400";
  const num = (v: unknown) => Number(v ?? 0);
  const readRows = await query<{ path: string; bot: string; org: string; ms: number }>(
    `SELECT path, bot, org, toUnixTimestamp64Milli(ts) AS ms FROM ${BOT_HITS} WHERE ${where} AND ${LIVE} ORDER BY ts DESC LIMIT ${MOST_READS}`,
    params,
  );
  const reads = readRows.map((r): HiddenRead => ({ path: r.path, at: num(r.ms), app: readerApp(r.bot, r.org) }));
  const apps = [...new Set(reads.map((r) => r.app))];
  const to = Math.min(p.to.getTime(), Date.now());
  let since = p.from.getTime();
  if (!reads.length) return { ...findHidden({ reads, direct: [], named: [], from: since, to }), since };
  // Only an app whose reads we see can tell us how often a visit has one.
  const visits = await query<{ session: string; landing: string; engine: string; ms: number }>(
    `SELECT session_id AS session, any(entry_path) AS landing, any(ai_engine) AS engine, toUnixTimestamp64Milli(minIf(ts, ${OPENED_PAGE})) AS ms
     FROM ${EVENTS}
     WHERE ${where} AND ((channel = 'ai_search' AND ai_engine IN {apps:Array(String)})
       OR (channel = 'direct' AND entry_path IN (SELECT path FROM ${BOT_HITS} WHERE ${where} AND ${LIVE})))
     GROUP BY session_id HAVING countIf(${OPENED_PAGE}) > 0 ORDER BY ms DESC LIMIT ${MOST_LANDINGS}`,
    { ...params, apps },
  );
  // A very busy site: the newest days that fit, whole on both sides.
  if (readRows.length === MOST_READS) since = Math.max(since, reads.at(-1)!.at);
  if (visits.length === MOST_LANDINGS) since = Math.max(since, num(visits.at(-1)!.ms));
  const inside = <T extends HiddenLanding>(list: T[]) =>
    since > p.from.getTime() ? list.filter((x) => x.at >= since) : list;
  const landing = (v: (typeof visits)[number]): HiddenDirect => ({
    session: v.session,
    path: v.landing,
    at: num(v.ms),
  });
  return {
    ...findHidden({
      reads: inside(reads),
      direct: inside(visits.filter((v) => !v.engine).map(landing)),
      named: inside(visits.filter((v) => v.engine).map(landing)),
      from: since,
      to,
    }),
    since,
  };
}
