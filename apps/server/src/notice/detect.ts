export type Metric = 'visits' | 'google' | 'ai' | 'sales';
/** Days of history a baseline uses: 8 weeks, so each weekday is seen 8 times. */
export const HISTORY = 56;
/** Fewer days than this and we say nothing: three weekly seasons, the same minimum Datadog documents. */
export const MIN_HISTORY = 21;
/** Days replayed to measure the site's own noise and alarm rate. */
export const REPLAY = 120;
/**
 * A day must be this many (calibrated) spreads from normal to be noticed. Chosen on the replay benchmark
 * (detect.test.ts).
 */
export const Z_ALARM = 3;
/** ...and moved at least this share of normal (a 3% dip on a big site is real but nobody needs to hear it)... */
const MIN_CHANGE = 0.25;
/** ...and by at least this many (visits, clicks or sales). */
export const MIN_COUNT = 5;
export const BUDGET = 2;

/** The square-root scale on which Poisson chance has a spread of about 1 (Anscombe). */
export const stab = (x: number): number => 2 * Math.sqrt(Math.max(0, x) + 0.375);

/**
 * The same idea for counts that swing more than chance (negative binomial, spread μ + μ²/k): on this scale
 * both kinds of noise have a spread of about 1. Square root for small counts, logarithm for big ones. k =
 * Infinity is pure chance, and gives `stab` exactly.
 */
const stabK = (x: number, k: number): number =>
  k === Infinity ? stab(x) : 2 * Math.sqrt(k) * Math.asinh(Math.sqrt((Math.max(0, x) + 0.375) / k));
const unstabK = (y: number, k: number): number => {
  if (y <= 0) return 0;
  const x = k === Infinity ? (y / 2) ** 2 - 0.375 : k * Math.sinh(y / (2 * Math.sqrt(k))) ** 2 - 0.375;
  return Math.max(0, x);
};

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * The mean without the `cut` share at each end: robust to a past spike, unbiased for small counts (a median
 * isn't).
 */
function trimmedMean(xs: number[], cut: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const k = s.length >= 5 ? Math.max(1, Math.floor(s.length * cut)) : 0;
  const mid = s.slice(k, s.length - k);
  return mid.reduce((a, b) => a + b, 0) / mid.length;
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** 0 = Sunday, from a 'YYYY-MM-DD' day. */
export const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

export interface Expect {
  /** what a normal day like this one would be */
  expected: number;
  /** the normal range: within two spreads */
  low: number;
  high: number;
  /** spreads from normal, on the square-root scale (before calibration) */
  z: number;
  /** the spread on that scale: 1 is pure chance, more means the site's days swing more than chance */
  scale: number;
  /** how much the days swing beyond chance (negative binomial k; Infinity = chance only) */
  k: number;
  /** a second baseline: the plain median of the same weekday over the history */
  weekdayMedian: number;
  zWeekday: number;
}

/** The baseline for day `t`, from the days before it only. Null with too little history. */
export function expectAt(values: number[], wd: number[], t: number): Expect | null {
  const from = Math.max(0, t - HISTORY);
  if (t - from < MIN_HISTORY || t >= values.length) return null;
  const hist = values.slice(from, t);
  const byDay: number[][] = [[], [], [], [], [], [], []];
  for (let i = from; i < t; i++) byDay[wd[i]!]!.push(values[i]!);
  const all = trimmedMean(hist, 0.1);
  // A factor per weekday: how this weekday compares with the average day (0.5 added so empty weekdays don't
  // divide by 0).
  const factor = byDay.map((xs) => (xs.length ? (trimmedMean(xs, 0.125) + 0.5) / (all + 0.5) : 1));
  const mean = factor.reduce((x, y) => x + y, 0) / 7;
  for (let d = 0; d < 7; d++) factor[d] = factor[d]! / mean;
  // The level from the last 4 weeks, with each day's weekday taken out.
  const r0 = Math.max(from, t - 28);
  const deseason: number[] = [];
  for (let i = r0; i < t; i++) deseason.push(values[i]! / factor[wd[i]!]!);
  const level = trimmedMean(deseason, 0.1);
  // How much more than chance those days swing: spread² = μ + μ²/k, from a robust spread of the raw misses.
  const miss: number[] = [];
  let fitSum = 0;
  for (let i = r0; i < t; i++) {
    const f = level * factor[wd[i]!]!;
    miss.push(values[i]! - f);
    fitSum += f;
  }
  const fitMean = fitSum / miss.length;
  const mm = median(miss);
  const robVar = (1.4826 * median(miss.map((m) => Math.abs(m - mm)))) ** 2;
  const invK = fitMean >= 1 ? Math.max(0, (robVar - fitMean) / fitMean ** 2) : 0;
  const k = invK > 1e-4 ? Math.max(1, 1 / invK) : Infinity;
  // How far those days strayed from the fit on the scale where that noise strays by 1. Never below 1.
  const res: number[] = [];
  for (let i = r0; i < t; i++) res.push(stabK(values[i]!, k) - stabK(level * factor[wd[i]!]!, k));
  const mr = median(res);
  const scale = Math.max(1, 1.4826 * median(res.map((r) => Math.abs(r - mr))));
  const expected = level * factor[wd[t]!]!;
  const z = (stabK(values[t]!, k) - stabK(expected, k)) / scale;
  const weekdayMedian = median(byDay[wd[t]!]!);
  return {
    expected,
    low: unstabK(stabK(expected, k) - 2 * scale, k),
    high: unstabK(stabK(expected, k) + 2 * scale, k),
    z,
    scale,
    k,
    weekdayMedian,
    zWeekday: (stabK(values[t]!, k) - stabK(weekdayMedian, k)) / scale,
  };
}

/**
 * Every day from `from` on, each scored against only the days before it (no peeking). Scoring each day once
 * and reusing it is what makes the replay cheap: a night's work for one series is about 120 baselines.
 */
export function expectAll(values: number[], wd: number[], from = 0): Array<Expect | null> {
  const out = new Array<Expect | null>(values.length).fill(null);
  for (let i = Math.max(0, from); i < values.length; i++) out[i] = expectAt(values, wd, i);
  return out;
}

/**
 * How much wider than textbook this site's noise is: the factor that puts 1 replayed day in 22 outside two
 * spreads (what honest Gaussian noise does: 4.6%). Never below 1. With under 30 replayed days we can't tell,
 * and keep 1.
 */
export function calibration(zs: number[]): number {
  if (zs.length < 30) return 1;
  return Math.max(1, quantile(zs.map(Math.abs), 0.954) / 2);
}

export interface Call {
  /** the calibrated distance from normal */
  zc: number;
  fired: boolean;
  dir: 'up' | 'down';
}

/** Whether a scored day is noticed at bar `bar`: far from normal, by a big enough share and count. */
export function call(value: number, e: Expect, c: number, bar = Z_ALARM): Call {
  const zc = e.z / c;
  const gap = value - e.expected;
  const fired =
    Math.abs(zc) >= bar && Math.abs(gap) >= MIN_COUNT && Math.abs(gap) >= MIN_CHANGE * Math.max(e.expected, 1);
  return { zc, fired, dir: gap >= 0 ? 'up' : 'down' };
}

export interface SeriesIn {
  metric: Metric;
  /** consecutive days, oldest first, 'YYYY-MM-DD' */
  days: string[];
  values: number[];
}

/** One series, scored: build it once with `scored()`, then ask about any day. */
interface Scored {
  s: SeriesIn;
  ex: Array<Expect | null>;
}

export function scored(s: SeriesIn, from = 0): Scored {
  return { s, ex: expectAll(s.values, s.days.map(weekdayOf), from) };
}

/** The scored days in the replay window before `t`. */
function pastOf(x: Scored, t: number): Array<Expect & { t: number }> {
  const out: Array<Expect & { t: number }> = [];
  for (let i = Math.max(0, t - REPLAY); i < t; i++) {
    const e = x.ex[i];
    if (e) out.push({ ...e, t: i });
  }
  return out;
}

export interface Detection extends Expect, Call {
  metric: Metric;
  t: number;
  day: string;
  value: number;
  /** the calibration factor (1 = the site's noise is as chance predicts) */
  c: number;
  bar: number;
  /**
   * replayed days at least as far out, the same way: "a day like this happened `count` times in the last `of`
   * days"
   */
  rare: { count: number; of: number };
}

/**
 * Day `t` of one scored series, with its calibration from the replay. Null when too young or the day is
 * missing.
 */
export function detectAt(x: Scored, t: number, bar = Z_ALARM): Detection | null {
  const e = x.ex[t];
  if (!e) return null;
  const past = pastOf(x, t);
  const c = calibration(past.map((p) => p.z));
  const cl = call(x.s.values[t]!, e, c, bar);
  const count = past.filter((p) => (cl.dir === 'up' ? p.z / c >= cl.zc : p.z / c <= cl.zc)).length;
  return {
    ...e,
    ...cl,
    metric: x.s.metric,
    t,
    day: x.s.days[t]!,
    value: x.s.values[t]!,
    c,
    bar,
    rare: { count, of: past.length },
  };
}

/**
 * The alarm budget: the lowest bar (from Z_ALARM up, in quarter steps) at which this site's replayed history
 * would have raised at most BUDGET findings a month, across all its series. Real past changes count too, so a
 * site with a lot going on hears only about the biggest ones; that is the point of a budget.
 */
export function budgetAt(
  series: Array<{ x: Scored; t: number }>,
  start = Z_ALARM,
): { bar: number; perMonth: number; days: number } {
  const all = series
    .map(({ x, t }) => {
      const past = pastOf(x, t);
      return { x, past, c: calibration(past.map((p) => p.z)) };
    })
    .filter((y) => y.past.length);
  const days = Math.max(0, ...all.map((y) => y.past.length));
  if (!days) return { bar: start, perMonth: 0, days: 0 };
  const alarmsAt = (bar: number) => {
    // A day counts once, however many series fired on it.
    const fired = new Set<string>();
    for (const y of all)
      for (const p of y.past) if (call(y.x.s.values[p.t]!, p, y.c, bar).fired) fired.add(y.x.s.days[p.t]!);
    return (fired.size / days) * 30;
  };
  let bar = start;
  let perMonth = alarmsAt(bar);
  while (perMonth > BUDGET && bar < 8) {
    bar += 0.25;
    perMonth = alarmsAt(bar);
  }
  return { bar, perMonth, days };
}
