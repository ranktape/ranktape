export type PeriodKey = 'today' | 'yesterday' | '24h' | '7d' | '30d' | '90d' | '12m' | 'month' | 'lastmonth' | 'custom';
export const PERIODS: PeriodKey[] = [
  'today',
  'yesterday',
  '24h',
  '7d',
  '30d',
  '90d',
  '12m',
  'month',
  'lastmonth',
  'custom',
];
/** Longest custom range. */
const MAX_RANGE_DAYS = 400;

export interface Period {
  key: PeriodKey;
  from: Date;
  to: Date;
  prevFrom: Date;
  prevTo: Date;
  interval: 'hour' | 'day';
  tz: string;
}

const DAY = 86_400_000;

/**
 * One date writer per time zone, kept: making one costs 50 millionths of a second, using it 1. There are
 * about 600 zones; the limit is for a stranger who writes them in every mix of capitals.
 */
const writers = new Map<string, Intl.DateTimeFormat>();
const WRITERS = 1000;
function writerFor(tz: string): Intl.DateTimeFormat {
  const kept = writers.get(tz);
  if (kept) return kept;
  const made = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  if (writers.size >= WRITERS) writers.clear();
  writers.set(tz, made);
  return made;
}

function parts(date: Date, tz: string) {
  const f = writerFor(tz).formatToParts(date);
  const get = (t: string) => Number(f.find((p) => p.type === t)?.value ?? 0);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') };
}

/** Milliseconds the zone is ahead of UTC at a given instant. */
function offsetMs(date: Date, tz: string): number {
  const p = parts(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** UTC instant of local midnight (in `tz`) on a calendar date (month is 1-12; overflow rolls over). */
export function localMidnight(y: number, m: number, d: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  let ts = localAt(y, m, d, 0, 0, 0, tz).getTime();
  // Where the clocks jump forward at midnight (Santiago, Havana, Beirut), the day has no 00:00 and the sum
  // above lands in the last hour of the day before: that day starts at the jump instead.
  const p = parts(new Date(ts), tz);
  if (Date.UTC(p.y, p.m - 1, p.d) < guess) ts += DAY - ((p.h * 60 + p.min) * 60 + p.s) * 1000;
  return new Date(ts);
}

/** UTC instant of a local wall-clock time (in `tz`) on a calendar date (month is 1-12; overflow rolls over). */
function localAt(y: number, m: number, d: number, h: number, min: number, s: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min, s);
  let ts = guess - offsetMs(new Date(guess), tz);
  const off2 = offsetMs(new Date(ts), tz);
  if (guess - off2 !== ts) ts = guess - off2;
  return new Date(ts);
}

/**
 * The same local wall-clock time `days` calendar days away, in `tz`. A week before Tuesday 14:05 is Tuesday
 * 14:05, also across a clock change, when that is 167 or 169 hours away. The start of a day stays the start
 * of a day, even on a day that starts at 01:00 because its clocks jumped at midnight.
 */
export function shiftLocalDays(date: Date, days: number, tz: string): Date {
  const p = parts(date, tz);
  if (startOfLocalDay(date, tz).getTime() === date.getTime()) return localMidnight(p.y, p.m, p.d + days, tz);
  const ms = ((date.getTime() % 1000) + 1000) % 1000;
  return new Date(localAt(p.y, p.m, p.d + days, p.h, p.min, p.s, tz).getTime() + ms);
}

/** Local calendar fields (and weekday, 0 = Sunday) of an instant in a time zone. */
export function localNow(date: Date, tz: string): { y: number; m: number; d: number; h: number; weekday: number } {
  const p = parts(date, tz);
  return { y: p.y, m: p.m, d: p.d, h: p.h, weekday: new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() };
}

/** UTC instant of local midnight (in `tz`) for the local day containing `date`. */
export function startOfLocalDay(date: Date, tz: string): Date {
  const p = parts(date, tz);
  return localMidnight(p.y, p.m, p.d, tz);
}

export function localDateKey(date: Date, tz: string): string {
  const p = parts(date, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function localHourKey(date: Date, tz: string): string {
  const p = parts(date, tz);
  return `${localDateKey(date, tz)} ${String(p.h).padStart(2, '0')}:00`;
}

function parseDay(v: string | undefined): { y: number; m: number; d: number } | null {
  const m = v?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  return check.getUTCMonth() === mo - 1 && check.getUTCDate() === d ? { y, m: mo, d } : null;
}

/**
 * Turn ?period= (and ?from=YYYY-MM-DD&to=YYYY-MM-DD for custom, both inclusive local dates) into a time
 * window in the site's time zone, plus the window it is compared with (`before`).
 */
export function resolvePeriod(
  key: string | undefined,
  tz: string,
  now = new Date(),
  range: { from?: string; to?: string } = {},
): Period {
  let k: PeriodKey = PERIODS.includes(key as PeriodKey) ? (key as PeriodKey) : '30d';
  let from: Date;
  let to = now;
  const today = parts(now, tz);
  if (k === 'custom') {
    const a = parseDay(range.from);
    const b = parseDay(range.to) ?? today;
    const start = a ? localMidnight(a.y, a.m, a.d, tz) : null;
    const endDay = localMidnight(b.y, b.m, b.d + 1, tz);
    const end = endDay.getTime() < now.getTime() ? endDay : now;
    if (start && end.getTime() > start.getTime() && end.getTime() - start.getTime() <= MAX_RANGE_DAYS * DAY) {
      from = start;
      to = end;
    } else {
      k = '30d';
    }
  }
  if (k === 'today') {
    from = startOfLocalDay(now, tz);
  } else if (k === 'yesterday') {
    to = startOfLocalDay(now, tz);
    from = localMidnight(today.y, today.m, today.d - 1, tz);
  } else if (k === '24h') {
    from = new Date(now.getTime() - DAY);
  } else if (k === 'month') {
    from = localMidnight(today.y, today.m, 1, tz);
  } else if (k === 'lastmonth') {
    from = localMidnight(today.y, today.m - 1, 1, tz);
    to = localMidnight(today.y, today.m, 1, tz);
  } else if (k === '12m') {
    from = localMidnight(today.y, today.m, today.d - 364, tz);
  } else if (k !== 'custom') {
    from = localMidnight(today.y, today.m, today.d - (Number(k.replace('d', '')) - 1), tz);
  }
  const len = to.getTime() - from!.getTime();
  const interval: Period['interval'] = len <= 2 * DAY + 3_600_000 ? 'hour' : 'day';
  return { key: k, from: from!, to, ...before(k, from!, to, tz, today), interval, tz };
}

/**
 * What it is compared with: the same days and the same hours earlier. A day that is still running is held
 * against that day up to this hour ("as many hours just before" held this morning against last night).
 * Several days are held against the same weekdays, whole weeks earlier, or a Saturday would look like a fall
 * beside a Thursday: a week against the week before, 30 days against those four weeks earlier (two days are
 * in both), 12 months against those 52 weeks earlier. Today is held against yesterday, as anybody would.
 */
function before(
  k: PeriodKey,
  from: Date,
  to: Date,
  tz: string,
  today: { y: number; m: number },
): Pick<Period, 'prevFrom' | 'prevTo'> {
  if (k === '24h') return { prevFrom: new Date(from.getTime() - DAY), prevTo: from };
  if (k === 'lastmonth') return { prevFrom: localMidnight(today.y, today.m - 2, 1, tz), prevTo: from };
  if (k === 'month') {
    // A shorter month has fewer days to compare with: then it is the whole of it.
    const p = parts(to, tz);
    const same = localAt(today.y, today.m - 1, p.d, p.h, p.min, p.s, tz);
    return { prevFrom: localMidnight(today.y, today.m - 1, 1, tz), prevTo: same < from ? same : from };
  }
  const days = k === 'today' || k === 'yesterday' ? 1 : weeksBack(dayCount({ from, to, tz })) * 7;
  return { prevFrom: shiftLocalDays(from, -days, tz), prevTo: shiftLocalDays(to, -days, tz) };
}

/**
 * The whole weeks nearest to so many days. Under three weeks always as many days or more, so the two never
 * share one.
 */
const weeksBack = (days: number): number => (days < 21 ? Math.ceil(days / 7) : Math.round(days / 7));

/**
 * How many days the period is, as a person counts them. "30 days" starts at a midnight and ends now, so its
 * length in hours is 29 days and a bit just after midnight: rounding that gave 29 days every morning and 30
 * every afternoon.
 */
export function dayCount(p: Pick<Period, 'from' | 'to' | 'tz'>): number {
  const midnight = startOfLocalDay(p.from, p.tz).getTime() === p.from.getTime();
  const days = midnight
    ? (Date.parse(localDateKey(new Date(p.to.getTime() - 1), p.tz)) - Date.parse(localDateKey(p.from, p.tz))) / DAY + 1
    : (p.to.getTime() - p.from.getTime()) / DAY;
  return Math.max(1, Math.round(days));
}

/** All bucket keys in the period, so charts show zero for empty hours/days. */
export function bucketKeys(p: Period): string[] {
  const keys: string[] = [];
  if (p.interval === 'hour') {
    if (p.to <= p.from) return keys;
    // Step on local hour boundaries (matters for zones like India, UTC+5:30). The first and the last hour are
    // asked for by their own moments: Lord Howe Island moves its clock by half an hour, so a step can begin
    // an hour before the period does, or pass over the hour that has only just begun.
    const add = (t: number) => {
      const k = localHourKey(new Date(t), p.tz);
      if (keys[keys.length - 1] !== k) keys.push(k);
    };
    const lp = parts(p.from, p.tz);
    const start = p.from.getTime() - (lp.min * 60 + lp.s) * 1000 - (p.from.getTime() % 1000);
    add(p.from.getTime());
    for (let t = start + 3_600_000; t < p.to.getTime(); t += 3_600_000) add(t);
    add(p.to.getTime() - 1);
  } else {
    // Every local day from the first to the one containing the last instant (the end is exclusive).
    const last = localDateKey(new Date(p.to.getTime() - 1), p.tz);
    for (let t = p.from.getTime() + DAY / 2; keys.length < 1000; t += DAY) {
      const k = localDateKey(new Date(t), p.tz);
      if (keys[keys.length - 1] !== k) keys.push(k);
      if (k >= last) break;
    }
  }
  return keys;
}
