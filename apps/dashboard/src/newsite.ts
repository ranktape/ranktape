import { todayIn } from './period';

export function chartStart(days: string[], firstVisitAt: number | null | undefined, tz: string, least = 7): number {
  if (!firstVisitAt) return 0;
  const first = todayIn(tz, new Date(firstVisitAt));
  const at = days.findIndex((d) => d >= first);
  if (at <= 0) return 0;
  return Math.max(0, Math.min(at - 1, days.length - least));
}

export const newerThan = (firstVisitAt: number | null | undefined, days: number, now = Date.now()): boolean =>
  Boolean(firstVisitAt && now - firstVisitAt < days * 86_400_000);

export const inFirstMonth = (firstVisitAt: number | null | undefined, tz: string, now = Date.now()): boolean =>
  Boolean(firstVisitAt && todayIn(tz, new Date(firstVisitAt)).slice(0, 7) === todayIn(tz, new Date(now)).slice(0, 7));

export function everyDay<T extends { day: string }>(days: string[], rows: T[], none: (day: string) => T): T[] {
  const by = new Map(rows.map((r) => [r.day, r]));
  const all = [...new Set([...days, ...by.keys()])].sort();
  return all.map((d) => by.get(d) ?? none(d));
}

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
