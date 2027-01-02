import type { Point } from './api';
import { bucketLabel, MONTHS } from './buckets';

/**
 * The one picture RankTape draws for "then and now" (components/Columns.tsx): a column for each hour, day,
 * week or month, held against the same one before. What is there now and was there then is the column; what
 * was gained stands on it, and what was lost is an empty place above it. Here is what goes into it.
 */
export interface Column {
  /** the first hour or day in it */
  key: string;
  /** and the last: the same one, unless it holds a week or a month */
  last: string;
  /** under it; '' for most of them when there are many */
  label: string;
  now: number;
  /** null: nothing to hold it against. Nobody was counting then, or that was another weekday. */
  before: number | null;
}
export type Each = 'hour' | 'day' | 'week' | 'month';
export type Counted = 'visitors' | 'revenue' | 'pageviews';

/** More days than this stand better as weeks, and more than that as months. */
const DAYS = 45;
const WEEKS = 200;
const weekday = (day: string): number => new Date(`${day.slice(0, 10)}T00:00:00Z`).getUTCDay();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A bucket and the one it is held against: the same weekday, or the same hour of a day, and both of them
 * counted.
 */
function fair(now: string, then: string | undefined, hours: boolean, since: string | null): boolean {
  if (!then) return false;
  // The day somebody came first was only counted from that visit on.
  if (since && then.slice(0, 10) <= since) return false;
  return hours ? now.slice(11) === then.slice(11) : weekday(now) === weekday(then);
}

/**
 * The columns of a period. People are an average a day once a column holds more than one (somebody who came
 * on two days is one person, so days can't be added up); money and pages are added.
 */
export function columnsOf(
  points: Point[],
  previous: Point[] | undefined,
  interval: 'hour' | 'day',
  what: Counted,
  { since = null, today = '' }: { since?: string | null; today?: string } = {},
): { each: Each; columns: Column[] } {
  const hours = interval === 'hour';
  const one = points.map((p, i): Column => {
    const then = previous?.[i];
    return {
      key: p.bucket,
      last: p.bucket,
      label: '',
      now: p[what],
      before: fair(p.bucket, then?.bucket, hours, since) ? then![what] : null,
    };
  });
  const n = one.length;
  if (hours)
    return {
      each: 'hour',
      columns: one.map((c) => ({
        ...c,
        label: n <= 8 || Number(c.key.slice(11, 13)) % 6 === 0 ? c.key.slice(11) : '',
      })),
    };
  if (n <= 8)
    return {
      each: 'day',
      columns: one.map((c) => ({ ...c, label: c.key === today ? 'Today' : WEEKDAYS[weekday(c.key)]! })),
    };
  // Counted back from the last, so the newest always says its name.
  if (n <= DAYS)
    return {
      each: 'day',
      columns: one.map((c, i) => ({ ...c, label: (n - 1 - i) % 7 === 0 ? bucketLabel(c.key, 'day') : '' })),
    };

  const groups: Column[][] = [];
  if (n <= WEEKS) for (let end = n; end > 0; end -= 7) groups.unshift(one.slice(Math.max(0, end - 7), end));
  else
    for (const c of one)
      groups.at(-1)?.[0]!.key.slice(0, 7) === c.key.slice(0, 7) ? groups.at(-1)!.push(c) : groups.push([c]);
  // Two or three days at an edge are no week and no month: they go with the one beside them.
  if (groups.length > 2 && groups[0]!.length < 4) groups.splice(0, 2, [...groups[0]!, ...groups[1]!]);
  if (groups.length > 2 && groups.at(-1)!.length < 4) groups.splice(-2, 2, [...groups.at(-2)!, ...groups.at(-1)!]);

  const each: Each = n <= WEEKS ? 'week' : 'month';
  const sum = (g: Column[], of: (c: Column) => number) =>
    g.reduce((t, c) => t + of(c), 0) / (what === 'visitors' ? g.length : 1);
  const month = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1]!;
  return {
    each,
    columns: groups.map((g, i) => {
      // A month is named after the month most of it is in, and a week only where a new month starts.
      const middle = g[Math.floor(g.length / 2)]!.key;
      const before = groups[i - 1];
      const label =
        each === 'month' || !before || month(middle) !== month(before[Math.floor(before.length / 2)]!.key)
          ? month(middle)
          : '';
      return {
        key: g[0]!.key,
        last: g.at(-1)!.key,
        label,
        now: sum(g, (c) => c.now),
        before: g.every((c) => c.before !== null) ? sum(g, (c) => c.before!) : null,
      };
    }),
  };
}

/**
 * What the picture is drawn from: how much of a column is still there, what was gained on top of it, and what
 * was lost.
 */
export const partsOf = (c: Pick<Column, 'now' | 'before'>): { stayed: number; gained: number; lost: number } => {
  const now = Math.max(0, c.now);
  const before = c.before === null ? now : Math.max(0, c.before);
  return { stayed: Math.min(now, before), gained: Math.max(0, now - before), lost: Math.max(0, before - now) };
};

/**
 * The words of a sign: "+36%", "−8%", "×15" when it is more than ten times as much, "+45" when there was
 * nothing before.
 */
export function signOf(
  now: number,
  before: number,
  format: (n: number) => string,
): { way: 'up' | 'down' | 'same'; says: string } {
  if (now === before) return { way: 'same', says: '=' };
  if (before <= 0)
    return now > before
      ? { way: 'up', says: `+${format(now - Math.max(0, before))}` }
      : { way: 'down', says: `−${format(before - now)}` };
  const share = Math.round((Math.abs(now - before) / before) * 100);
  if (!share) return { way: 'same', says: '=' };
  if (now > before) return { way: 'up', says: share >= 1000 ? `×${Math.round(now / before)}` : `+${share}%` };
  return { way: 'down', says: `−${share}%` };
}
