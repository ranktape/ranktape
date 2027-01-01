export const NORMAL_PAST = 28;
export const NORMAL_MIN = 14;
export const NORMAL_LOW_Q = 0.05;
export const NORMAL_HIGH_Q = 0.95;

export type NormalWord = 'usual' | 'high' | 'low' | 'new' | 'none';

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

export function normalRange(past: number[]): NormalRange | null {
  if (past.length < NORMAL_MIN) return null;
  const s = [...past].sort((a, b) => a - b);
  return { low: quantileOf(s, NORMAL_LOW_Q), high: quantileOf(s, NORMAL_HIGH_Q) };
}

export interface Judged {
  word: NormalWord;
  below: number;
  above: number;
}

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
      return t.sessions > 0 ? Math.round((t.pageviews / t.sessions) * 10) / 10 : null;
  }
}

export type NormalLike = 'day' | '24h' | 'week' | 'days';

export interface NormalStrip {
  past: number[];
  value: number | null;
  low: number | null;
  high: number | null;
  word: NormalWord;
  below: number;
  above: number;
}

export interface NormalAnswer {
  like: NormalLike | null;
  weekday: number | null;
  periods: number;
  strips: Partial<Record<PulseMetric, NormalStrip>>;
}
