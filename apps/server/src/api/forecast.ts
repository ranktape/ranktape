import { CONE_MIN_DAYS, cone, type ConeDay, type ConeScore } from '@ranktape/shared';
import type { Site } from '../db/app';
import { localDateKey, resolvePeriod, shiftLocalDays, startOfLocalDay } from './period';
import { firstVisitAt, timeseries, type Filters } from './stats';

const HISTORY_DAYS = 182;
const AHEAD = 14;

interface ForecastAnswer {
  days: Array<ConeDay & { date: string }>;
  score: ConeScore | null;
  past: Array<{ date: string; visitors: number }>;
  needs: number;
}

export async function forecast(site: Site, f: Filters, now = new Date()): Promise<ForecastAnswer> {
  const tz = site.timezone;
  const today = startOfLocalDay(now, tz);
  const first = await firstVisitAt(site);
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
