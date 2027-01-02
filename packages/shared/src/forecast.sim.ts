/** Made-up websites to try the forecast on (forecast.test.ts, scripts/claims.ts). Never used on a real one. */

/** A seeded random number, so the backtest is the same on every computer. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function poisson(r: () => number, mean: number): number {
  if (mean > 50) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal(r)));
  const l = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > l);
  return k - 1;
}
export function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

/**
 * A made-up site's visitors per day: its own week (quiet weekends or busy ones), a level that wanders,
 * day-to-day noise wider than counting alone (some days are just better), and now and then a spike (a post
 * that took off).
 */
export function madeUpDays(r: () => number, days = 182): number[] {
  const base = Math.exp(Math.log(5) + r() * Math.log(400));
  const week = Array.from({ length: 7 }, () => 0.6 + r() * 0.8);
  let level = Math.log(base);
  const out: number[] = [];
  for (let t = 0; t < days; t++) {
    level += 0.03 * normal(r);
    const spike = r() < 0.015 ? 2 + r() * 3 : 1;
    const mean = Math.exp(level + 0.15 * normal(r)) * week[t % 7]! * spike;
    out.push(poisson(r, mean));
  }
  return out;
}
