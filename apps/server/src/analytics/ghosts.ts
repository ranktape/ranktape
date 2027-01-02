import { looksLikeAPage, pageFinder, readerApp } from '@ranktape/shared';
import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, query } from '../db/clickhouse';
import { cachedReport, scope } from '../api/stats';
import type { Period } from '../api/period';
import { OPENED_PAGE } from './counted';

/**
 * Pages AI thinks a site has. When someone asks an AI something, it opens an address it believes in; some of
 * those were never there, or moved. The person gets an answer without you in it, or lands on "not found".
 * Every row here was opened by an AI app for someone who was asking, and the page's own server said there is
 * nothing at that address.
 *
 * Whether it was ever a page is said only as far as we know: `once` when we have seen it answer before.
 */
export interface Ghost {
  path: string;
  /** times an AI app opened it for someone asking, in the dates */
  asked: number;
  /** all reads of it by AI and search companies, those included */
  reads: number;
  /** visitors an AI answer sent to it */
  people: number;
  /** the AI apps that opened it for someone, the most first */
  apps: string[];
  last: number;
  /** we have seen this address work before: it moved. Otherwise we never did */
  once: boolean;
  /**
   * the real page it was probably meant to be, or the part of the site it belongs to; null when nothing here
   * is like it
   */
  to: { path: string; how: 'page' | 'section' } | null;
}
export interface Ghosts {
  rows: Ghost[];
  /** addresses that were missing in the dates and answer now, and how often AI has opened them since */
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
  // Newest answer first: an address that was missing and answers now has been put right. An unknown answer
  // (0) is neither.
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
    // Real pages: people opened them, and no server ever told us they are missing. A "not found" page counts
    // its own visits, so without the second half a missing address could be offered as the answer to another
    // one.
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
