import { todayIn } from './period';

/**
 * A new site has a first day. A chart of the last 30 days would start with weeks of zeros from before we were
 * there, and a flat line at nothing says "nobody came" when the truth is "nobody was counting yet". So a day
 * chart starts the day before the first visit ever, and always keeps at least a week, so one good day never
 * fills the whole width.
 */
export function chartStart(days: string[], firstVisitAt: number | null | undefined, tz: string, least = 7): number {
  if (!firstVisitAt) return 0;
  const first = todayIn(tz, new Date(firstVisitAt));
  const at = days.findIndex((d) => d >= first);
  // Not in these dates (all of them are before it), or on their very first day: the dates as asked for.
  if (at <= 0) return 0;
  return Math.max(0, Math.min(at - 1, days.length - least));
}

/**
 * Whether a site's first visit was less than `days` days ago. Unknown (still loading, or nobody yet) is not
 * "new".
 */
export const newerThan = (firstVisitAt: number | null | undefined, days: number, now = Date.now()): boolean =>
  Boolean(firstVisitAt && now - firstVisitAt < days * 86_400_000);

/**
 * Whether the first visit was in the month that is running now: there is no month before it to set beside
 * this one.
 */
export const inFirstMonth = (firstVisitAt: number | null | undefined, tz: string, now = Date.now()): boolean =>
  Boolean(firstVisitAt && todayIn(tz, new Date(firstVisitAt)).slice(0, 7) === todayIn(tz, new Date(now)).slice(0, 7));

/**
 * One number a day for every day asked for: a day with nothing is a day at zero, not a day left out. Left
 * out, two visits three weeks apart are drawn side by side and the line reads "steady".
 */
export function everyDay<T extends { day: string }>(days: string[], rows: T[], none: (day: string) => T): T[] {
  const by = new Map(rows.map((r) => [r.day, r]));
  // A row outside the days asked for would be a number the reader never sees: it is kept, in its place.
  const all = [...new Set([...days, ...by.keys()])].sort();
  return all.map((d) => by.get(d) ?? none(d));
}

/**
 * The days a small daily chart shows: from the site's first day (or an earlier read of it), each with its
 * rows.
 */
export function shownDays(
  days: string[] | undefined,
  seen: string[],
  firstVisitAt: number | null | undefined,
  tz: string,
): string[] {
  const all = everyDay(
    days ?? [],
    [...new Set(seen)].map((day) => ({ day })),
    (day) => ({ day }),
  ).map((d) => d.day);
  const earliest = seen.length ? all.indexOf([...seen].sort()[0]!) : all.length;
  return all.slice(Math.min(chartStart(all, firstVisitAt, tz), earliest));
}
