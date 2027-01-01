export interface ConeDay {
  h: number;
  mid: number;
  lo80: number;
  hi80: number;
  lo95: number;
  hi95: number;
}

export interface ConeScore {
  checked: number;
  in80: number;
  in95: number;
  miss: number;
  plainMiss: number;
}

export interface Cone {
  days: ConeDay[];
  score: ConeScore | null;
}

export const CONE_MIN_DAYS = 35;
const PAST_ORIGINS = 91;
const HALF_LIFE = 7;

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

export function sameDayLastWeek(y: number[], end: number, H: number): number[] {
  return Array.from({ length: H }, (_, i) => y[end - 6 + (i % 7)]!);
}

const miss = (actual: number, mid: number) => Math.log1p(actual) - Math.log1p(Math.max(0, mid));
const back = (mid: number, q: number) => Math.max(0, Math.expm1(Math.log1p(Math.max(0, mid)) + q));

export function cone(y: number[], H = 14): Cone | null {
  const days = coneDays(y, H);
  return days ? { days, score: scoreOf(y, H) } : null;
}

export function coneDays(y: number[], H = 14): ConeDay[] | null {
  const n = y.length;
  if (n < CONE_MIN_DAYS || H < 1) return null;
  const bucket = (h: number) => Math.min(3, Math.floor((h - 1) / 7));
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

  const levelsFor = (b: number) => {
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

export function quantile(s: number[], p: number): number {
  if (!s.length) return 0;
  const x = (s.length - 1) * p;
  const i = Math.floor(x);
  return s[i]! + (s[Math.min(s.length - 1, i + 1)]! - s[i]!) * (x - i);
}
