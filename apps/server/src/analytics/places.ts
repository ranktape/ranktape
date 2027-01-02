import { visitorPosition } from '@ranktape/shared';
import type { Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { scope, type Filters } from '../api/stats';
import type { Period } from '../api/period';
import { OPENED_PAGE } from './counted';
import { SALE } from './money';

export interface Place {
  lat: number;
  lon: number;
  country: string;
  /** the town, when the position is known (a spot at a country's middle has none) */
  city: string;
  /** people at this spot */
  n: number;
  /** how many of them bought */
  paid: number;
}

/**
 * Visitors in the chosen dates and filters as spots on the planet, rounded to about 50 km so nobody can be
 * picked out. Visits without a position sit at their country's middle (no town); someone with no place at all
 * isn't on it.
 *
 * One spot per person, where they opened their first page in these dates, so the spots add up to the visitors
 * on the dashboard (analytics/counted.ts). Someone whose address moved halfway (a phone between towers) is
 * still one person.
 */
export async function places(site: Site, p: Period, f: Filters): Promise<Place[]> {
  const { where, params } = await scope(site, p.from, p.to, f);
  const rows = await query<{ la: number; lo: number; cc: string; ct: string; n: number; paid: number }>(
    `SELECT round(la0 / 0.5) * 0.5 AS la, round(lo0 / 0.5) * 0.5 AS lo, cc, any(ct0) AS ct, count() AS n, countIf(bought) AS paid
     FROM (SELECT visitor_id, argMinIf(lat, ts, ${OPENED_PAGE}) AS la0, argMinIf(lon, ts, ${OPENED_PAGE}) AS lo0,
                  argMinIf(country, ts, ${OPENED_PAGE}) AS cc, argMinIf(city, ts, ${OPENED_PAGE}) AS ct0,
                  max(${SALE}) AS bought
           FROM ${EVENTS} WHERE ${where} AND type IN ('pageview', 'revenue') GROUP BY visitor_id HAVING countIf(${OPENED_PAGE}) > 0)
     GROUP BY la, lo, cc ORDER BY n DESC LIMIT 600`,
    params,
  );
  const spots = new Map<string, Place>();
  for (const r of rows) {
    const known = Number(r.la) !== 0 || Number(r.lo) !== 0;
    const pos = known ? [Number(r.la), Number(r.lo)] : visitorPosition(r.cc);
    if (!pos) continue;
    const k = `${pos[0]}|${pos[1]}`;
    const had = spots.get(k);
    if (had) {
      had.n += Number(r.n);
      had.paid += Number(r.paid);
    } else
      spots.set(k, {
        lat: pos[0]!,
        lon: pos[1]!,
        country: r.cc,
        city: known ? r.ct || '' : '',
        n: Number(r.n),
        paid: Number(r.paid),
      });
  }
  return [...spots.values()];
}
