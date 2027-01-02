/**
 * The forecast cone: the next days of a daily count (visitors), with an 80% and a 95% band, and its own
 * score.
 *
 * The middle line is the site's own week: each weekday's usual share of its week, times the recent level (the
 * last weeks with each day divided by its weekday's share, recent days weighing more). The bands are not a
 * formula's guess: the same method is run from each of the site's past days as if it were "today", and how
 * far the real days fell from it, horizon by horizon, gives the band (split conformal prediction). So an 80%
 * band is wide enough to have held 80% of this site's own past days, and the score says how often it really
 * did.
 *
 * Pure: no clock, no database. The server gives the days (oldest first, complete days only).
 */

export interface ConeDay {
  /** days after the last known day: 1 is tomorrow */
  h: number;
  mid: number;
  /** 80% band */
  lo80: number;
  hi80: number;
  /** 95% band */
  lo95: number;
  hi95: number;
}

export interface ConeScore {
  /** past forecasts checked: one per day and horizon */
  checked: number;
  /** share of them inside their 80% and 95% bands */
  in80: number;
  in95: number;
  /** average miss of the middle line, and of "same day last week", on the same days */
  miss: number;
  plainMiss: number;
}

export interface Cone {
  days: ConeDay[];
  score: ConeScore | null;
}

/** Five weeks of days before there is a week to learn and a past to check it on. */
export const CONE_MIN_DAYS = 35;
/** How many past "todays" the bands learn from, at most. */
const PAST_ORIGINS = 91;
const HALF_LIFE = 7;

/** Each weekday's usual share of its week (mean 1), from the last eight whole weeks ending at day `end`. */
export function weekdayShares(y: number[], end = y.length - 1, weeks = 8): number[] {
  const byDay: number[][] = [[], [], [], [], [], [], []];
  for (let w = 0; w < weeks; w++) {
    const last = end - 7 * w;
    const first = last - 6;
    if (first < 0) break;
    let sum = 0;
    for (let t = first; t <= last; t++) sum += y[t]!;
    const mean = sum / 7;
    if (mean <= 0) continue;
    for (let t = first; t <= last; t++) byDay[t % 7]!.push(y[t]! / mean);
  }
  const med = byDay.map((r) => (r.length ? median(r) : 1));
  const avg = med.reduce((a, b) => a + b, 0) / 7;
  return avg > 0 ? med.map((m) => m / avg) : [1, 1, 1, 1, 1, 1, 1];
}

/** The middle line from day `end`: h = 1…H days after it. */
export function middle(y: number[], end: number, H: number): number[] {
  const share = weekdayShares(y, end);
  let num = 0;
  let den = 0;
  for (let k = 0; k < 56 && end - k >= 0; k++) {
    const t = end - k;
    const s = share[t % 7]!;
    if (s <= 0) continue;
    const w = 0.5 ** (k / HALF_LIFE);
    num += w * (y[t]! / s);
    den += w;
  }
  const level = den > 0 ? num / den : 0;
  return Array.from({ length: H }, (_, i) => level * share[(end + 1 + i) % 7]!);
}

/** The plain guess to beat: the same weekday in the last week known. */
export function sameDayLastWeek(y: number[], end: number, H: number): number[] {
  return Array.from({ length: H }, (_, i) => y[end - 6 + (i % 7)]!);
}

const miss = (actual: number, mid: number) => Math.log1p(actual) - Math.log1p(Math.max(0, mid));
const back = (mid: number, q: number) => Math.max(0, Math.expm1(Math.log1p(Math.max(0, mid)) + q));

/**
 * The cone for the next H days after the last day of `y`, with its score. null when there are fewer than
 * CONE_MIN_DAYS days.
 */
export function cone(y: number[], H = 14): Cone | null {
  const days = coneDays(y, H);
  return days ? { days, score: scoreOf(y, H) } : null;
}

/** The cone's days alone. */
export function coneDays(y: number[], H = 14): ConeDay[] | null {
  const n = y.length;
  if (n < CONE_MIN_DAYS || H < 1) return null;
  // How far the real days fell from the middle line, run from each past day as if it were today. Horizons
  // near each other share their misses (1–7 days, 8–14, …) so each band has enough of them.
  const bucket = (h: number) => Math.min(3, Math.floor((h - 1) / 7));
  // Plain misses, on the log scale.
  const past: Array<{ o: number; h: number; at: number; score: number }> = [];
  const firstOrigin = Math.max(27, n - 1 - PAST_ORIGINS - H);
  for (let o = firstOrigin; o < n - 1; o++) {
    const steps = Math.min(H, n - 1 - o);
    const f = middle(y, o, steps);
    for (let h = 1; h <= steps; h++) past.push({ o, h, at: o + h, score: miss(y[o + h]!, f[h - 1]!) });
  }
  if (past.length < 20) return null;
  const sortedOf = (m: number[]) => [...m].sort((x, y) => x - y);
  const byBucket = [0, 1, 2, 3].map((b) => sortedOf(past.filter((r) => bucket(r.h) === b).map((r) => r.score)));
  const pooled = sortedOf(past.map((r) => r.score));
  const poolFor = (b: number) => (byBucket[b]!.length >= 30 ? byBucket[b]! : pooled);

  // Misses come in streaks (a spike or a new level lasts days), so many past days teach as much as a few
  // independent ones: n × (1 − ρ) / (1 + ρ), with ρ how much one day's miss follows the day before's. A band
  // learned from few lessons is widened by the usual finite-sample margin of conformal prediction, (n + 1) /
  // n, so it keeps its promise on average instead of only when the past happened to be typical. Never past
  // half the misses it promises, though: with very few lessons that margin would reach the single worst day
  // the site ever had.
  const levelsFor = (b: number) => {
    // The streaks of one horizon in the middle of the group, day after day.
    const h = Math.min(H, 7 * b + 4);
    const series = past.filter((r) => r.h === h).map((r) => r.score);
    const rho = Math.max(0, Math.min(0.95, lagOne(series)));
    const lessons = Math.max(5, (series.length * (1 - rho)) / (1 + rho));
    const outside = (inside: number) => Math.max((1 - inside) / 4, (1 - inside) / 2 - inside / 2 / lessons);
    return { lo95: outside(0.95), lo80: outside(0.8), hi80: 1 - outside(0.8), hi95: 1 - outside(0.95) };
  };
  const q = [0, 1, 2, 3].map((b) => {
    const s = poolFor(b);
    const l = levelsFor(b);
    return {
      lo95: quantile(s, l.lo95),
      lo80: quantile(s, l.lo80),
      hi80: quantile(s, l.hi80),
      hi95: quantile(s, l.hi95),
    };
  });
  return middle(y, n - 1, H).map((m, i) => {
    const b = q[bucket(i + 1)]!;
    return {
      h: i + 1,
      mid: m,
      lo80: back(m, b.lo80),
      hi80: back(m, b.hi80),
      lo95: back(m, b.lo95),
      hi95: back(m, b.hi95),
    };
  });
}

/**
 * The cone's own score, like a weather forecast's: for each of the last 8 weeks' days as "today", the cone it
 * would have drawn from the days before only, checked against what really came.
 */
export function scoreOf(y: number[], H = 14, weeks = 8): ConeScore | null {
  const n = y.length;
  let checked = 0;
  let in80 = 0;
  let in95 = 0;
  let missSum = 0;
  let plainSum = 0;
  for (let o = Math.max(CONE_MIN_DAYS - 1, n - 1 - weeks * 7); o < n - 1; o++) {
    const days = coneDays(y.slice(0, o + 1), H);
    if (!days) continue;
    const plain = sameDayLastWeek(y, o, H);
    for (const d of days) {
      const t = o + d.h;
      if (t >= n) break;
      const real = y[t]!;
      checked++;
      if (real >= d.lo80 && real <= d.hi80) in80++;
      if (real >= d.lo95 && real <= d.hi95) in95++;
      missSum += Math.abs(real - d.mid);
      plainSum += Math.abs(real - plain[d.h - 1]!);
    }
  }
  if (!checked) return null;
  return {
    checked,
    in80: in80 / checked,
    in95: in95 / checked,
    miss: missSum / checked,
    plainMiss: plainSum / checked,
  };
}

/** How much each value follows the one before it (lag-one autocorrelation), 0 when it can't be told. */
function lagOne(v: number[]): number {
  if (v.length < 3) return 0;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < v.length; i++) {
    den += (v[i]! - m) ** 2;
    if (i) num += (v[i]! - m) * (v[i - 1]! - m);
  }
  return den > 0 ? num / den : 0;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return quantile(s, 0.5);
}

/** Linear between the two nearest of sorted `s`. */
export function quantile(s: number[], p: number): number {
  if (!s.length) return 0;
  const x = (s.length - 1) * p;
  const i = Math.floor(x);
  return s[i]! + (s[Math.min(s.length - 1, i + 1)]! - s[i]!) * (x - i);
}
