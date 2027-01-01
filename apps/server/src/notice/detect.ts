export type Metric = 'visits' | 'google' | 'ai' | 'sales';
export const HISTORY = 56;
export const MIN_HISTORY = 21;
export const REPLAY = 120;
export const Z_ALARM = 3;
const MIN_CHANGE = 0.25;
export const MIN_COUNT = 5;
export const BUDGET = 2;

export const stab = (x: number): number => 2 * Math.sqrt(Math.max(0, x) + 0.375);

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

export const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

export interface Expect {
  expected: number;
  low: number;
  high: number;
  z: number;
  scale: number;
  k: number;
  weekdayMedian: number;
  zWeekday: number;
}

export function expectAt(values: number[], wd: number[], t: number): Expect | null {
  const from = Math.max(0, t - HISTORY);
  if (t - from < MIN_HISTORY || t >= values.length) return null;
  const hist = values.slice(from, t);
  const byDay: number[][] = [[], [], [], [], [], [], []];
  for (let i = from; i < t; i++) byDay[wd[i]!]!.push(values[i]!);
  const all = trimmedMean(hist, 0.1);
  const factor = byDay.map((xs) => (xs.length ? (trimmedMean(xs, 0.125) + 0.5) / (all + 0.5) : 1));
  const mean = factor.reduce((x, y) => x + y, 0) / 7;
  for (let d = 0; d < 7; d++) factor[d] = factor[d]! / mean;
  const r0 = Math.max(from, t - 28);
  const deseason: number[] = [];
  for (let i = r0; i < t; i++) deseason.push(values[i]! / factor[wd[i]!]!);
  const level = trimmedMean(deseason, 0.1);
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

export function expectAll(values: number[], wd: number[], from = 0): Array<Expect | null> {
  const out = new Array<Expect | null>(values.length).fill(null);
  for (let i = Math.max(0, from); i < values.length; i++) out[i] = expectAt(values, wd, i);
  return out;
}

export function calibration(zs: number[]): number {
  if (zs.length < 30) return 1;
  return Math.max(1, quantile(zs.map(Math.abs), 0.954) / 2);
}

export interface Call {
  zc: number;
  fired: boolean;
  dir: 'up' | 'down';
}

export function call(value: number, e: Expect, c: number, bar = Z_ALARM): Call {
  const zc = e.z / c;
  const gap = value - e.expected;
  const fired =
    Math.abs(zc) >= bar && Math.abs(gap) >= MIN_COUNT && Math.abs(gap) >= MIN_CHANGE * Math.max(e.expected, 1);
  return { zc, fired, dir: gap >= 0 ? 'up' : 'down' };
}

export interface SeriesIn {
  metric: Metric;
  days: string[];
  values: number[];
}

interface Scored {
  s: SeriesIn;
  ex: Array<Expect | null>;
}

export function scored(s: SeriesIn, from = 0): Scored {
  return { s, ex: expectAll(s.values, s.days.map(weekdayOf), from) };
}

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
  c: number;
  bar: number;
  rare: { count: number; of: number };
}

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
