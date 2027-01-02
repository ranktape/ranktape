/**
 * What the days before a release looked like beside the days after it, from the points already on the chart.
 * The day it went live is mixed and today isn't over, so neither counts; both sides have the same number of
 * days, 14 at most, and always whole weeks once there is one (a side with one more Sunday would say the
 * release did what a Sunday does).
 */
export interface Around {
  /** days on each side */
  days: number;
  /** people a day */
  before: number;
  after: number;
}
const MOST_DAYS = 14;

/**
 * `first`: the first day this site was counted at all. `today`: the day that is still running. Null: no whole
 * day on both sides yet.
 */
export function around(
  points: ReadonlyArray<{ bucket: string; visitors: number }>,
  day: string,
  today: string,
  first = 0,
): Around | null {
  const at = points.findIndex((p) => p.bucket === day);
  if (at < 0) return null;
  const end = points.findIndex((p) => p.bucket >= today);
  const after = (end < 0 ? points.length : end) - at - 1;
  const room = Math.min(at - first, after, MOST_DAYS);
  const days = room >= 7 ? room - (room % 7) : room;
  if (days < 1) return null;
  const mean = (from: number) => points.slice(from, from + days).reduce((n, p) => n + p.visitors, 0) / days;
  return { days, before: mean(at - days), after: mean(at + 1) };
}

/** "8.4", "41", "1.2K": one decimal only where it says something. */
export const aDay = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K` : n < 10 && n % 1 ? n.toFixed(1) : String(Math.round(n));
