import { CONE_MIN_DAYS, cone, type ConeDay, type ConeScore } from '@ranktape/shared';
import type { Site } from '../db/app';
import { localDateKey, resolvePeriod, shiftLocalDays, startOfLocalDay } from './period';
import { firstVisitAt, timeseries, type Filters } from './stats';

/**
 * The next two weeks of visitors as a cone (packages/shared/src/forecast.ts), with its own score: how often
 * its likely range held on this site's last eight weeks. Built from whole days in the site's own time zone,
 * from its first visit on (days before the site existed aren't quiet days), half a year at most. Today is the
 * first day of the cone.
 */

/** Days of history the cone learns from. */
const HISTORY_DAYS = 182;
const AHEAD = 14;

interface ForecastAnswer {
  /** the next days, today first, each with its local date */
  days: Array<ConeDay & { date: string }>;
  score: ConeScore | null;
  /** the last four weeks as they were, to draw the cone from */
  past: Array<{ date: string; visitors: number }>;
  /** whole days still needed before there is a cone (0 when there is one) */
  needs: number;
}

export async function forecast(site: Site, f: Filters, now = new Date()): Promise<ForecastAnswer> {
  const tz = site.timezone;
  const today = startOfLocalDay(now, tz);
  const first = await firstVisitAt(site);
  // We couldn't tell when the site began: without it, days before the site existed would look like quiet
  // days.
  if (first === undefined) throw new Error(`could not tell when ${site.id} had its first visit`);
  if (first === null) return { days: [], score: null, past: [], needs: CONE_MIN_DAYS };
  const p = resolvePeriod('custom', tz, now, {
    from: localDateKey(shiftLocalDays(today, -HISTORY_DAYS, tz), tz),
    to: localDateKey(shiftLocalDays(today, -1, tz), tz),
  });
  const since = localDateKey(new Date(first), tz);
  const { points } = await timeseries(site, p, f);
  const days = points.filter((x) => x.bucket >= since).map((x) => ({ date: x.bucket, visitors: Number(x.visitors) }));
  const past = days.slice(-28);
  const c = cone(
    days.map((d) => d.visitors),
    AHEAD,
  );
  if (!c) return { days: [], score: null, past, needs: Math.max(1, CONE_MIN_DAYS - days.length) };
  return {
    days: c.days.map((d) => ({ ...d, date: localDateKey(shiftLocalDays(today, d.h - 1, tz), tz) })),
    score: c.score,
    past,
    needs: 0,
  };
}
