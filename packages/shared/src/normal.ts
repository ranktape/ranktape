/**
 * Is today normal? Each number on Home's pulse against the same number in the site's last comparable periods
 * (the same weekday for a single day), and the range most of them fell in. The server
 * (apps/server/src/api/normal.ts) and the dashboard (components/NormalStrip.tsx) both use these, so the band
 * and the word under a number are one rule.
 *
 * Why quantiles and not mean ± 2 sd: a site's days are skewed and small sites' counts are tiny, so a mean and
 * a spread are pulled by the one odd day and assume a bell shape that isn't there. Quantiles of the site's
 * own past periods assume nothing: "most past Tuesdays had between 31 and 58". Quantile dotplots, which draw
 * exactly these, led to the best decisions in a CHI 2018 study. And at 20 visits a day chance alone swings a
 * day ±45%, which is why an up-arrow alone says so little.
 */

/** How many past periods are read: 28 Tuesdays for a Tuesday, 28 weeks for a week. */
export const NORMAL_PAST = 28;
/** Fewer comparable periods than this, and we say "too new to tell" and draw no band. */
export const NORMAL_MIN = 14;
/**
 * The band is the middle 90% of the past periods (5th to 95th percentile), robust to one wild period on each
 * side. With 28 past periods an ordinary one still lands outside it about 1 time in 6 by chance, half above
 * and half below. So the word describes ("high for a Tuesday": higher than nearly all past Tuesdays), it
 * never claims something happened; that is the brain's job, with its own alarm budget
 * (apps/server/src/notice/).
 */
export const NORMAL_LOW_Q = 0.05;
export const NORMAL_HIGH_Q = 0.95;

/**
 * usual / high / low against the band; new: under NORMAL_MIN periods; none: this period has no value (no
 * visits yet).
 */
export type NormalWord = 'usual' | 'high' | 'low' | 'new' | 'none';

/**
 * The q-quantile of values sorted from small to big: linear between neighbours, the default of R (type 7) and
 * numpy.
 */
export function quantileOf(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export interface NormalRange {
  low: number;
  high: number;
}

/** The middle 90% of the past periods, or null when there are too few of them to tell. */
export function normalRange(past: number[]): NormalRange | null {
  if (past.length < NORMAL_MIN) return null;
  const s = [...past].sort((a, b) => a - b);
  return { low: quantileOf(s, NORMAL_LOW_Q), high: quantileOf(s, NORMAL_HIGH_Q) };
}

export interface Judged {
  word: NormalWord;
  /** past periods strictly below this one ("higher than 25 of the last 28 Tuesdays") */
  below: number;
  /** past periods strictly above it */
  above: number;
}

/** Where this period falls among the past ones. On the edge of the band counts as usual. */
export function judge(
  value: number | null | undefined,
  past: number[],
  range: NormalRange | null = normalRange(past),
): Judged {
  if (value === null || value === undefined || !Number.isFinite(value)) return { word: 'none', below: 0, above: 0 };
  const below = past.filter((v) => v < value).length;
  const above = past.filter((v) => v > value).length;
  if (!range) return { word: 'new', below, above };
  return { word: value > range.high ? 'high' : value < range.low ? 'low' : 'usual', below, above };
}

/** The numbers on Home's pulse that get a strip. */
export const PULSE_METRICS = [
  'visitors',
  'sessions',
  'revenue',
  'conversion_rate',
  'goal_conversion_rate',
  'revenue_per_visitor',
  'bounce_rate',
  'avg_engaged_s',
  'pages_per_visit',
] as const;
export type PulseMetric = (typeof PULSE_METRICS)[number];

/** The part of the overview's totals (api/stats.ts `totals`) the pulse shows. */
export interface PulseTotals {
  visitors: number;
  sessions: number;
  pageviews: number;
  revenue: number;
  conversion_rate: number;
  goal_conversion_rate: number;
  revenue_per_visitor: number;
  bounce_rate: number;
  avg_engaged_s: number;
}

/**
 * One number of the pulse, from a period's totals. A share or an average of nobody is no value at all (not
 * 0%), so a period without visitors is left out of that number's past rather than counted as a day when
 * nobody bought.
 */
export function pulseValue(t: PulseTotals, m: PulseMetric): number | null {
  switch (m) {
    case 'visitors':
    case 'sessions':
    case 'revenue':
      return t[m];
    case 'conversion_rate':
    case 'goal_conversion_rate':
    case 'revenue_per_visitor':
      return t.visitors > 0 ? t[m] : null;
    case 'bounce_rate':
    case 'avg_engaged_s':
      return t.sessions > 0 ? t[m] : null;
    case 'pages_per_visit':
      // The same rounding as the number on Home (pages/Home.tsx perVisit).
      return t.sessions > 0 ? Math.round((t.pageviews / t.sessions) * 10) / 10 : null;
  }
}

/**
 * What a period is compared with: a weekday, the same 24 hours, the same week, or the same few days, of past
 * weeks.
 */
export type NormalLike = 'day' | '24h' | 'week' | 'days';

export interface NormalStrip {
  /** the number in each comparable period, oldest first (periods where it has no value are left out) */
  past: number[];
  /** this period's value, worked out the same way */
  value: number | null;
  /** the middle 90% of `past`; null under NORMAL_MIN periods */
  low: number | null;
  high: number | null;
  word: NormalWord;
  below: number;
  above: number;
}

export interface NormalAnswer {
  /** null: a period longer than a week, which no site has 14 comparable ones of (14 months for 30 days) */
  like: NormalLike | null;
  /** 0 = Sunday: the weekday of a single day, in the site's own time zone */
  weekday: number | null;
  /** comparable periods since the site's first visit, at most NORMAL_PAST */
  periods: number;
  strips: Partial<Record<PulseMetric, NormalStrip>>;
}
