import { looksLikeAPage, pageFinder, readerApp } from '@ranktape/shared';
import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, query } from '../db/clickhouse';
import { cachedReport, scope } from '../api/stats';
import type { Period } from '../api/period';
import { OPENED_PAGE } from './counted';

export interface Ghost {
  path: string;
  asked: number;
  reads: number;
  people: number;
  apps: string[];
  last: number;
  once: boolean;
  to: { path: string; how: 'page' | 'section' } | null;
}
export interface Ghosts {
  rows: Ghost[];
  caught: Array<{ path: string; since: number }>;
}

interface Row {
  p: string;
  app_bots: Array<[string, string]>;
  asked: number;
  n: number;
  newest: number;
  state: number;
  worked: number;
  after: number;
}
const MISSING = 'status IN (404, 410)';
const WORKS = 'status >= 200 AND status < 400';

export const ghosts = (site: Site, p: Period): Promise<Ghosts> =>
  cachedReport('ghosts', site, p, {}, () => ghostsNow(site, p));

async function ghostsNow(site: Site, p: Period): Promise<Ghosts> {
  const { where, params } = await scope(site, p.from, p.to);
  const rows = await query<Row>(
    `SELECT path AS p, groupUniqArrayIf(12)((bot, org), purpose = 'user_fetch' AND ${MISSING}) AS app_bots,
            countIf(purpose = 'user_fetch' AND ${MISSING}) AS asked, countIf(${MISSING}) AS n, toUnixTimestamp64Milli(max(ts)) AS newest,
            argMaxIf(status, ts, status > 0) AS state, countIf(${WORKS} AND ts < bad_at) AS worked, countIf(${WORKS} AND ts > bad_at) AS after
     FROM (SELECT *, maxIf(ts, ${MISSING}) OVER (PARTITION BY path) AS bad_at FROM ${BOT_HITS} WHERE ${where} AND verified != 2)
     GROUP BY path HAVING asked > 0 ORDER BY asked DESC, n DESC, p LIMIT 200`,
    params,
  );
  const pages = rows.filter((r) => looksLikeAPage(r.p));
  const still = pages.filter((r) => Number(r.state) === 404 || Number(r.state) === 410).slice(0, 40);
  const caught = pages
    .filter((r) => Number(r.state) > 0 && Number(r.state) < 400 && Number(r.after) > 0)
    .slice(0, 12)
    .map((r) => ({ path: r.p, since: Number(r.after) }));
  if (!still.length) return { rows: [], caught };
  const missing = still.map((r) => r.p);
  const [sent, real] = await Promise.all([
    query<{ p: string; n: number }>(
      `SELECT entry_path AS p, uniqIf(visitor_id, ${OPENED_PAGE}) AS n FROM ${EVENTS} WHERE ${where} AND channel = 'ai_search' AND entry_path IN {missing:Array(String)} GROUP BY entry_path`,
      { ...params, missing },
    ),
    query<{ p: string }>(
      `SELECT path AS p FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' AND ts > now() - INTERVAL 90 DAY
         AND path NOT IN (SELECT path FROM ${BOT_HITS} WHERE site_id = {site:String} AND ts > now() - INTERVAL 90 DAY GROUP BY path HAVING argMaxIf(status, ts, status > 0) >= 400)
       GROUP BY path HAVING uniq(visitor_id) >= 2 ORDER BY count() DESC LIMIT 1500`,
      { site: site.id },
    ),
  ]);
  const people = new Map(sent.map((r) => [r.p, Number(r.n)]));
  const meant = pageFinder(real.map((r) => r.p));
  return {
    rows: still
      .map((r): Ghost => {
        const near = meant(r.p);
        return {
          path: r.p,
          asked: Number(r.asked),
          reads: Number(r.n),
          people: people.get(r.p) ?? 0,
          apps: [...new Set(r.app_bots.map(([bot, org]) => readerApp(bot, org)))],
          last: Number(r.newest),
          once: Number(r.worked) > 0,
          to: near && { path: near.to, how: near.how },
        };
      })
      .sort((a, b) => b.asked + b.people - (a.asked + a.people) || b.last - a.last),
    caught,
  };
}
