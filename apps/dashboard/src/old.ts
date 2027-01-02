import type { OldLine } from '@ranktape/shared/src/old/days';
import { addDays, rangeOf, todayIn } from './period';
import type { Route } from './router';

/**
 * Old numbers on Home's chart: what another tool counted before RankTape did
 * (apps/server/src/connect/old.ts). They are drawn beside ours and never added to them.
 */

/** Old numbers are one a day: dates drawn by the hour, or narrowed to some of the people, have none to show. */
export function wantsOld(r: Pick<Route, 'period' | 'from' | 'to' | 'filters'>, tz: string): boolean {
  const range = rangeOf(r, tz);
  return (
    Boolean(range) &&
    Object.keys(r.filters).length === 0 &&
    Date.parse(range![1]) - Date.parse(range![0]) >= 2 * 86_400_000
  );
}

export function ownFrom(days: string[], firstVisitAt: number | null | undefined, tz: string): number {
  if (firstVisitAt === undefined) return 0;
  if (firstVisitAt === null) return days.length;
  const first = todayIn(tz, new Date(firstVisitAt));
  const at = days.findIndex((d) => d >= first);
  return at < 0 ? days.length : at;
}

/** The tools that have something in the dates on screen, the one that fills most of them first. */
export const inDates = (lines: OldLine[]): OldLine[] =>
  lines.filter((l) => l.days.length > 0).sort((a, b) => b.days.length - a.days.length);

/** Which tool's line is drawn. The one the owner chose, or none when they chose none. */
export function drawn(lines: OldLine[], days: string[], own: number, choice: string | null): OldLine | null {
  if (choice === 'off') return null;
  const here = inDates(lines);
  return (
    here.find((l) => l.id === choice) ?? here.find((l) => own > 0 && l.days[0]![0] < (days[own] ?? '9999')) ?? null
  );
}

/**
 * One tool's days laid over the chart's own: a day inside its time with nobody is a zero, a day outside it is
 * nothing.
 */
export function laid(line: OldLine, days: string[]): Array<[people: number, visits: number, views: number] | null> {
  const by = new Map(line.days.map(([day, ...n]) => [day, n] as const));
  return days.map((d) => by.get(d) ?? (d >= line.from && d <= line.to ? [0, 0, 0] : null));
}

const KEY = 'rt_old:';
export const oldChoice = (site: string): string | null => localStorage.getItem(KEY + site);
export const chooseOld = (site: string, id: string): void => localStorage.setItem(KEY + site, id);

/** The middle of a day, for writing its date the same way everywhere. */
export const noon = (day: string): number => new Date(`${day}T12:00:00`).getTime();

/**
 * The shortest of the dates on offer that show these days, up to a year of them: the newest year, when they
 * end long ago.
 */
export function whereTheyShow(
  from: string,
  to: string,
  tz: string,
  now = new Date(),
): Pick<Route, 'period' | 'from' | 'to'> {
  const today = todayIn(tz, now);
  const since = (n: number) => addDays(today, -(n - 1));
  if (to < since(365)) return { period: 'custom', from: from > addDays(to, -364) ? from : addDays(to, -364), to };
  return { period: from >= since(30) ? '30d' : from >= since(90) ? '90d' : '12m', from: undefined, to: undefined };
}

/**
 * Years of days as a line of at most `most` points, each the average day of its stretch. A missing day is a
 * day at nothing.
 */
export function soft(days: Array<{ date: string; visits: number }>, most: number): number[] {
  if (!days.length) return [];
  const at = (d: string) => Math.round(Date.parse(d) / 86_400_000);
  const first = at(days[0]!.date);
  const all = at(days[days.length - 1]!.date) - first + 1;
  const n = Math.min(most, all);
  const sums = Array.from({ length: n }, () => 0);
  const wide = Array.from({ length: n }, () => 0);
  for (let i = 0; i < all; i++) wide[Math.floor((i * n) / all)]!++;
  for (const d of days) sums[Math.floor(((at(d.date) - first) * n) / all)]! += d.visits;
  return sums.map((v, i) => v / wide[i]!);
}
