import type { Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { tzLiteral } from '../api/stats';
import { PERSON, withKnown } from './person';
import { mondayOf, whoCameBack } from './whoback';

export async function retention(site: Site, weeks = 8, now = new Date()) {
  const w = Math.min(16, Math.max(2, weeks));
  const from = new Date(now.getTime() - w * 7 * 86_400_000);
  const lookback = new Date(from.getTime() - 52 * 7 * 86_400_000);
  const tz = tzLiteral(site.timezone || 'UTC');
  const params = { site: site.id, from: chTime(from), lookback: chTime(lookback) };
  const range = `site_id = {site:String} AND ts >= {lookback:DateTime64(3, 'UTC')}`;
  const rows = await query<{ cohort: string; n: number; people: number }>(
    `SELECT toString(cw) AS cohort, dateDiff('week', cw, wk) AS n, count() AS people
     FROM (SELECT k, toStartOfWeek(min(ts), 1, ${tz}) AS cw, groupUniqArray(toStartOfWeek(ts, 1, ${tz})) AS weeks
           FROM (SELECT ${PERSON} AS k, ts FROM ${EVENTS} ${withKnown(range)}
                 WHERE ${range} AND type = 'pageview' AND (user_id != '' OR w_known != '' OR startsWith(visitor_id, 'a_')))
           GROUP BY k
           -- whole weeks only: the week the window starts in is partly outside it
           HAVING cw > toStartOfWeek({from:DateTime64(3, 'UTC')}, 1, ${tz}))
     ARRAY JOIN weeks AS wk
     GROUP BY cohort, n ORDER BY cohort, n`,
    params,
  );
  const { cohorts: out, average } = whoCameBack(rows, mondayOf(now, site.timezone || 'UTC'));
  const trackable = out.reduce((a, c) => a + c.size, 0);
  return {
    weeks: w,
    cohorts: out,
    average,
    available: trackable > 0,
    note: trackable
      ? null
      : 'Retention needs people we can recognise across days: call ranktape.identify(userId) after login, or turn on attribution mode (data-attribution="true").',
  };
}
