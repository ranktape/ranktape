import type { Period, Route } from './router';

/**
 * Calendar math for the ‹ › period arrows. Mirrors the server (api/period.ts): "Last N days" means the N
 * local days ending today, in the site's time zone.
 */

type Day = string;

export function todayIn(tz: string, now = new Date()): Day {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    now,
  );
}

function toUtc(d: Day): number {
  const [y, m, dd] = d.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, dd);
}
function fromUtc(ms: number): Day {
  return new Date(ms).toISOString().slice(0, 10);
}
export function addDays(d: Day, n: number): Day {
  return fromUtc(toUtc(d) + n * 86_400_000);
}
function daysBetween(a: Day, b: Day): number {
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
}
function monthStart(d: Day, delta = 0): Day {
  const [y, m] = d.split('-').map(Number) as [number, number];
  return fromUtc(Date.UTC(y, m - 1 + delta, 1));
}

/** The inclusive local-date range a route covers, or null for "Last 24 hours" (a rolling window). */
export function rangeOf(r: Pick<Route, 'period' | 'from' | 'to'>, tz: string): [Day, Day] | null {
  const t = todayIn(tz);
  switch (r.period) {
    case 'today':
      return [t, t];
    case 'yesterday':
      return [addDays(t, -1), addDays(t, -1)];
    case '7d':
      return [addDays(t, -6), t];
    case '30d':
      return [addDays(t, -29), t];
    case '90d':
      return [addDays(t, -89), t];
    case '12m':
      return [addDays(t, -364), t];
    case 'month':
      return [monthStart(t), t];
    case 'lastmonth':
      return [monthStart(t, -1), addDays(monthStart(t), -1)];
    case 'custom':
      return r.from ? [r.from, r.to ?? t] : null;
    default:
      return null;
  }
}

const PRESET_BY_LEN: Record<number, Period> = { 1: 'today', 7: '7d', 30: '30d', 90: '90d', 365: '12m' };

/** The route patch for one step back (-1) or forward (+1), or null when there's nowhere to go. */
export function stepPeriod(
  r: Pick<Route, 'period' | 'from' | 'to'>,
  tz: string,
  dir: -1 | 1,
): Pick<Route, 'period' | 'from' | 'to'> | null {
  const t = todayIn(tz);
  if (r.period === 'month' && dir === -1) return { period: 'lastmonth', from: undefined, to: undefined };
  if (r.period === 'lastmonth' && dir === 1) return { period: 'month', from: undefined, to: undefined };
  if (r.period === 'lastmonth' && dir === -1) {
    const start = monthStart(t, -2);
    return { period: 'custom', from: start, to: addDays(monthStart(t, -1), -1) };
  }
  const range = rangeOf(r, tz);
  if (!range) return null;
  const len = daysBetween(range[0], range[1]) + 1;
  const from = addDays(range[0], dir * len);
  const to = addDays(range[1], dir * len);
  if (from > t) return null;
  if (to >= t) {
    // Back at "now": use the preset again so the label reads "Last 30 days", not dates.
    const preset = PRESET_BY_LEN[len];
    if (preset) return { period: preset, from: undefined, to: undefined };
    return { period: 'custom', from, to: t };
  }
  if (len === 1 && to === addDays(t, -1)) return { period: 'yesterday', from: undefined, to: undefined };
  return { period: 'custom', from, to };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function short(d: Day, withYear: boolean): string {
  const [y, m, dd] = d.split('-').map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${dd}${withYear ? `, ${y}` : ''}`;
}

/** "Oct 4 – Nov 2" (or one day) for custom ranges. */
export function rangeLabel(from: Day, to: Day, tz: string): string {
  const thisYear = todayIn(tz).slice(0, 4);
  const withYear = from.slice(0, 4) !== thisYear || to.slice(0, 4) !== thisYear;
  if (from === to) return short(from, withYear);
  return `${short(from, withYear)} – ${short(to, withYear)}`;
}
