/**
 * The replay benchmark's made-up world (detect.test.ts runs it; `bun -e` can too, with another bar, to tune).
 * Seeded, so every run sees the same sites: sizes from 2 to 3,000 visits a day, a weekday pattern, a slow
 * trend, and day-to-day swings wider than chance (negative binomial, as real web counts are). Each site has
 * visits, and some have Google clicks, AI-answer visits and sales, at realistic shares. Test code only:
 * nothing in the server uses it.
 */
import { Z_ALARM, budgetAt, detectAt, scored, weekdayOf, type Metric, type SeriesIn } from './detect';
import {
  BUDGET,
  HISTORY_BLOCKS,
  LEVEL_BLOCKS,
  MIN_SPIKE,
  OLD_RULE,
  QUIET_MS,
  STEP_MS,
  learn,
  levels,
  oldRule,
  overLine,
  rankFor,
  scoreFor,
} from '../alerts/spike';

// a seeded world

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rnd = () => number;
const normal = (r: Rnd) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
function gamma(shape: number, r: Rnd): number {
  if (shape < 1) return gamma(shape + 1, r) * r() ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normal(r);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = r();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
const lgamma = (x: number) => {
  // Stirling with two terms: plenty for x ≥ 10, where it is used.
  return (x - 0.5) * Math.log(x) - x + 0.5 * Math.log(2 * Math.PI) + 1 / (12 * x) - 1 / (360 * x ** 3);
};
function poisson(lam: number, r: Rnd): number {
  if (lam <= 0) return 0;
  if (lam < 30) {
    const L = Math.exp(-lam);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= r();
    } while (p > L);
    return k - 1;
  }
  // PTRS (Hörmann 1993), exact for large means.
  const slam = Math.sqrt(lam);
  const b = 0.931 + 2.53 * slam;
  const a = -0.059 + 0.02483 * b;
  const inva = 1.1239 + 1.1328 / (b - 3.4);
  const vr = 0.9277 - 3.6224 / (b - 2);
  for (;;) {
    const u = r() - 0.5;
    const v = r();
    const us = 0.5 - Math.abs(u);
    const k = Math.floor(((2 * a) / us + b) * u + lam + 0.43);
    if (us >= 0.07 && v <= vr) return k;
    if (k < 0 || (us < 0.013 && v > us)) continue;
    if (Math.log(v) + Math.log(inva) - Math.log(a / (us * us) + b) <= -lam + k * Math.log(lam) - lgamma(k + 1))
      return k;
  }
}
/**
 * A day's count: chance (Poisson) around a mean that itself swings from day to day (gamma), i.e. negative
 * binomial.
 */
export const nb = (mu: number, k: number, r: Rnd) => poisson(gamma(k, r) * (mu / k), r);

export const N = 300;
const START = Date.UTC(2026, 0, 5);
export const DAYS = Array.from({ length: N }, (_, i) => new Date(START + i * 86_400_000).toISOString().slice(0, 10));
const WD = DAYS.map(weekdayOf);
export const FIRST = 56 + 120;

interface Sim {
  size: number;
  k: number;
  /** mean of each series on day t */
  mu: (m: Metric, t: number) => number;
  has: Record<Metric, boolean>;
}

export function world(seed: number, sites: number): Sim[] {
  const r = rng(seed);
  return Array.from({ length: sites }, () => {
    const size = Math.exp(Math.log(2) + r() * (Math.log(3000) - Math.log(2)));
    const weekend = 0.4 + r() * 0.7;
    const f = [weekend, ...Array.from({ length: 5 }, () => 0.9 + r() * 0.2), weekend * (0.9 + r() * 0.2)];
    const trend = -0.3 + r() * 0.9;
    const k = [5, 20, 100][Math.floor(r() * 3)]!;
    const share: Record<Metric, number> = { visits: 1, google: 0.35, ai: 0.03, sales: 0.01 };
    const has: Record<Metric, boolean> = { visits: true, google: r() < 0.6, ai: true, sales: r() < 0.5 };
    return { size, k, has, mu: (m, t) => size * share[m] * f[WD[t]!]! * (1 + (trend * t) / N) };
  });
}

function seriesOf(s: Sim, m: Metric, r: Rnd, plant?: { t: number; times: number }): SeriesIn {
  const values = DAYS.map((_, t) => nb(s.mu(m, t) * (plant && plant.t === t ? plant.times : 1), s.k, r));
  return { metric: m, days: DAYS, values };
}

export const SITES = world(20261222, 300);
const METRICS_OF = (s: Sim) => (['visits', 'google', 'ai', 'sales'] as Metric[]).filter((m) => s.has[m]);

// the old rule, replayed every 5 minutes on made-up 5-minute counts

const BINS = 288;
const PROFILE = (() => {
  const p = Array.from({ length: BINS }, (_, b) => 1 + 0.8 * Math.sin(2 * Math.PI * (b / BINS - 0.3)));
  const sum = p.reduce((a, b) => a + b, 0);
  return p.map((x) => x / sum);
})();

/**
 * Made-up 5-minute visit counts for days [from, to): each day's level swings (gamma), then chance in each 5
 * minutes.
 */
function binsOf(s: Sim, r: Rnd, from: number, to: number, plant?: { t: number; times: number }): number[] {
  const bins: number[] = [];
  for (let t = from; t < to; t++) {
    const lamDay = gamma(s.k, r) * (s.mu('visits', t) / s.k) * (plant && plant.t === t ? plant.times : 1);
    for (let b = 0; b < BINS; b++) bins.push(poisson(lamDay * PROFILE[b]!, r));
  }
  return bins;
}
/** The 15 minutes the check at 5-minute step `end` counts. */
const win = (bins: number[], end: number) => bins[end]! + bins[end - 1]! + bins[end - 2]!;
/**
 * The old rule at one check: 15 minutes ≥ 3× the same 15 minutes' 7-day average, and ≥ 20 (alerts.ts
 * `oldRule`).
 */
const oldAt = (bins: number[], i: number) => {
  let base = 0;
  for (let d = 1; d <= 7; d++) base += win(bins, i - d * BINS);
  return oldRule(win(bins, i), base / 7, OLD_RULE.factor, OLD_RULE.minVisitors);
};
const QUIET = QUIET_MS / STEP_MS;

/** alerts.ts traffic_spike, run every 5 minutes with its 3-hour quiet time. Returns the days it fired on. */
function oldRuleFires(s: Sim, r: Rnd, from: number, to: number, plant?: { t: number; times: number }): Set<number> {
  const first = from - 7;
  const bins = binsOf(s, r, first, to, plant);
  const fired = new Set<number>();
  let quietUntil = -1;
  for (let i = 7 * BINS; i < bins.length; i++) {
    if (i < quietUntil) continue;
    if (oldAt(bins, i)) {
      fired.add(first + Math.floor(i / BINS));
      quietUntil = i + QUIET;
    }
  }
  return fired;
}

// the traffic alert's learned line (alerts/spike.ts), on the same 5-minute counts

/** Sites of one size (visits a day), with the world's weekday patterns, trends and swings. */
export function sitesOf(size: number, n: number, seed: number): Sim[] {
  return world(seed, n).map((s) => ({ ...s, size, mu: (m, t) => s.mu(m, t) * (size / s.size) }));
}

interface SpikeRun {
  /** alarms over the checks judged, for the learned line and for the old rule, each with its own quiet time */
  learned: number;
  old: number;
  /** whether each fired at a check whose 15 minutes hold the burst's start (within 15 minutes of it) */
  learnedFound: boolean;
  oldFound: boolean;
  /** blocks where the replay's line was checked against alerts/spike.ts `learn` (with `verify`) */
  verified: number;
}

/**
 * Both rules, every 5 minutes, on one site's made-up days [0, to), judged from day `from` (after 90 days of
 * history). The learned line is alerts/spike.ts's: each 3-hour block's busiest 15 minutes, the r-th busiest
 * of the blocks since the first visit in the last 90 days, floored at MIN_SPIKE; under 30 days the old rule
 * stands in, as it does live. `burst`: that many extra visits in the 15 minutes from step `at` (a link shared
 * somewhere busy).
 */
export function spikeRun(
  s: Sim,
  r: Rnd,
  from: number,
  to: number,
  burst?: { at: number; visits: number },
  verify = false,
): SpikeRun {
  const bins = binsOf(s, r, 0, to);
  if (burst)
    for (let j = 0; j < 3; j++) bins[burst.at + j]! += Math.floor(burst.visits / 3) + (j < burst.visits % 3 ? 1 : 0);
  const blocks = Math.ceil(bins.length / QUIET);
  const tops = new Array<number>(blocks).fill(0);
  for (let i = 2; i < bins.length; i++)
    tops[Math.floor(i / QUIET)] = Math.max(tops[Math.floor(i / QUIET)]!, win(bins, i));
  const since = tops.findIndex((t) => t > 0);
  const level = levels(tops);
  const scoreOf = (x: number) => scoreFor(tops[x]!, level[x]!);
  // The scores the line learns from, kept sorted: blocks [lo, hi), the last 90 days before this block, each
  // with a week of history since the first visit.
  const sorted: number[] = [];
  const at = (v: number) => {
    let a = 0;
    let z = sorted.length;
    while (a < z) {
      const m = (a + z) >> 1;
      if (sorted[m]! < v) a = m + 1;
      else z = m;
    }
    return a;
  };
  const first = from * BINS;
  const out: SpikeRun = { learned: 0, old: 0, learnedFound: false, oldFound: false, verified: 0 };
  let quietNew = -1;
  let quietOld = -1;
  let bar: number | null = null;
  let block = -1;
  let lo = 0;
  let hi = 0;
  for (let i = first; i < bins.length; i++) {
    const b = Math.floor(i / QUIET);
    if (b !== block) {
      const wantLo = Math.max(since < 0 ? b : since + LEVEL_BLOCKS, b - HISTORY_BLOCKS);
      if (block < 0) lo = hi = Math.min(wantLo, b);
      for (; hi < b; hi++) if (hi >= wantLo) sorted.splice(at(scoreOf(hi)), 0, scoreOf(hi));
      for (; lo < wantLo; lo++) if (lo < hi) sorted.splice(at(scoreOf(lo)), 1);
      lo = Math.max(lo, wantLo);
      block = b;
      const rank = rankFor(sorted.length);
      bar = rank >= 1 ? sorted[sorted.length - rank]! : null;
      // The replay keeps its scores sorted to be fast; now and then it checks it agrees with alerts/spike.ts
      // `learn`, which the alert itself uses, on the same 97 days.
      if (verify && b % 97 === 0 && b >= HISTORY_BLOCKS + LEVEL_BLOCKS) {
        const from = b - HISTORY_BLOCKS - LEVEL_BLOCKS;
        const live = learn({ from, to: b, since: since < from ? from : since, tops: tops.slice(from, b) });
        if (live.bar !== bar || live.level !== level[b])
          throw new Error(
            `replay and alert disagree at block ${b}: ${bar} vs ${live.bar}, level ${level[b]} vs ${live.level}`,
          );
        for (const v of [MIN_SPIKE, 10, 40])
          if (overLine(live, v) !== (bar !== null && v >= MIN_SPIKE && scoreFor(v, level[b]!) > bar))
            throw new Error(`replay and alert disagree on ${v} visits at block ${b}`);
        out.verified++;
      }
    }
    const cur = win(bins, i);
    const hit = burst !== undefined && i >= burst.at && i <= burst.at + 2;
    if (i >= quietNew && (bar === null ? oldAt(bins, i) : cur >= MIN_SPIKE && scoreFor(cur, level[block]!) > bar)) {
      out.learned++;
      quietNew = i + QUIET;
      if (hit) out.learnedFound = true;
    }
    if (i >= quietOld && oldAt(bins, i)) {
      out.old++;
      quietOld = i + QUIET;
      if (hit) out.oldFound = true;
    }
  }
  return out;
}

export interface SpikeBench {
  size: number;
  sites: number;
  /** false alarms per site per month, nothing planted */
  learned: number;
  old: number;
  /** sites whose replay went over 1 a month */
  over: number;
  /** found within 15 minutes, in %, by burst */
  found: Array<{ burst: string; visits: number; learned: number; old: number }>;
}

/** Sites of one size: nothing planted for 210 judged days, then one burst each at a random 5-minute step. */
export function spikeBench(size: number, sites = 100): SpikeBench {
  const FROM = 90;
  const days = N - FROM;
  const list = sitesOf(size, sites, 20261223 + size);
  const r = rng(size);
  let learned = 0;
  let old = 0;
  let over = 0;
  for (const s of list) {
    const run = spikeRun(s, r, FROM, N);
    learned += run.learned;
    old += run.old;
    if ((run.learned / days) * 30 > BUDGET) over++;
  }
  const found: SpikeBench['found'] = [];
  for (const [burst, share] of [
    ['half a day of visits in 15 minutes', 0.5],
    ['a quarter of a day of visits in 15 minutes', 0.25],
  ] as const) {
    const visits = Math.round(size * share);
    let a = 0;
    let b = 0;
    for (const s of list) {
      const at = FROM * BINS + Math.floor(r() * (days * BINS - 3));
      const run = spikeRun(s, r, FROM, N, { at, visits });
      a += run.learnedFound ? 1 : 0;
      b += run.oldFound ? 1 : 0;
    }
    found.push({ burst, visits, learned: Math.round((a / sites) * 100), old: Math.round((b / sites) * 100) });
  }
  return { size, sites, learned: perMonth(learned, sites, days), old: perMonth(old, sites, days), over, found };
}

/** The same rule on whole days (today ≥ 3× the last 7 days' average and ≥ 20): the daily version of it. */
function oldRuleDaily(values: number[], t: number): boolean {
  let base = 0;
  for (let d = 1; d <= 7; d++) base += values[t - d]!;
  base /= 7;
  return values[t]! >= 20 && values[t]! >= 3 * Math.max(base, 1);
}

// the benchmark

const perMonth = (alarms: number, sites: number, days: number) =>
  Math.round((alarms / (sites * days)) * 30 * 1000) / 1000;
const share = ([a, b]: [number, number]) => (b ? Math.round((a / b) * 100) : 0);

export interface NoChange {
  brain: number;
  brainDays: number;
  old15: number;
  oldDaily: number;
  barsUp: number;
  siteDays: number;
  ms: number;
}

/** Nothing planted: every alarm is a false alarm. Per site per month. */
export function noChange(bar?: number, oldSites = 100, sites = SITES, seed = 1): NoChange {
  const r = rng(seed);
  let alarms = 0;
  let alarmDays = 0;
  let oldDaily = 0;
  let barsUp = 0;
  const started = performance.now();
  for (const site of sites) {
    const xs = METRICS_OF(site).map((m) => scored(seriesOf(site, m, r)));
    for (let t = FIRST; t < N; t++) {
      const b = budgetAt(
        xs.map((x) => ({ x, t })),
        bar,
      ).bar;
      if (b > (bar ?? Z_ALARM)) barsUp++;
      let any = false;
      for (const x of xs) {
        if (detectAt(x, t, b)?.fired) {
          alarms++;
          any = true;
        }
      }
      if (any) alarmDays++;
      if (oldRuleDaily(xs[0]!.s.values, t)) oldDaily++;
    }
  }
  const ms = performance.now() - started;
  const days = N - FIRST;
  let old15 = 0;
  const r15 = rng(2);
  for (const site of sites.slice(0, oldSites)) old15 += oldRuleFires(site, r15, FIRST, N).size;
  return {
    brain: perMonth(alarms, sites.length, days),
    brainDays: perMonth(alarmDays, sites.length, days),
    old15: oldSites ? perMonth(old15, oldSites, days) : 0,
    oldDaily: perMonth(oldDaily, sites.length, days),
    barsUp,
    siteDays: sites.length * days,
    ms,
  };
}

export const PLANTS = [
  { name: 'visits ×3 for a day', times: 3 },
  { name: 'visits ×2 for a day', times: 2 },
  { name: 'visits ×1.5 for a day', times: 1.5 },
  { name: 'visits −30% for a day', times: 0.7 },
  { name: 'visits halved for a day', times: 0.5 },
  { name: 'visits gone for a day (tracking broke)', times: 0 },
];
export const SIZES = ['under 20 a day', '20 to 200 a day', '200+ a day'] as const;
/**
 * Sites by how much their days swing beyond chance, among those with 20+ visits a day (under 20, chance
 * rules).
 */
export const GROUPS = [
  '20+ a day, days swing ±10%',
  '20+ a day, days swing ±22%',
  '20+ a day, days swing ±45%',
  'under 20 a day',
] as const;
const sizeOf = (s: Sim) => (s.size < 20 ? SIZES[0] : s.size < 200 ? SIZES[1] : SIZES[2]);
const groupOf = (s: Sim) => (s.size < 20 ? GROUPS[3] : s.k >= 100 ? GROUPS[0] : s.k >= 20 ? GROUPS[1] : GROUPS[2]);

export interface Planted {
  /** found, the right way round, in %: by plant, then by size or by group */
  bySize: Record<string, Record<string, number>>;
  byGroup: Record<string, Record<string, number>>;
  /** the old rule, on the first `oldSites` sites, by group */
  old: Record<string, Record<string, number>>;
}

/** One change planted on day 250 of each site's visits. */
export function planted(bar?: number, oldSites = 100, sites = SITES, seed = 3): Planted {
  const PLANT = 250;
  const r = rng(seed);
  const r15 = rng(4);
  const out: Planted = { bySize: {}, byGroup: {}, old: {} };
  const add = (m: Record<string, [number, number]>, key: string, hit: number) => {
    const cell = (m[key] ??= [0, 0]);
    cell[0] += hit;
    cell[1]++;
  };
  for (const k of PLANTS) {
    const bySize: Record<string, [number, number]> = {};
    const byGroup: Record<string, [number, number]> = {};
    const old: Record<string, [number, number]> = {};
    for (const [i, site] of sites.entries()) {
      const plant = { t: PLANT, times: k.times };
      const xs = METRICS_OF(site).map((m) =>
        scored(seriesOf(site, m, r, m === 'visits' ? plant : undefined), PLANT - 121),
      );
      const b = budgetAt(
        xs.map((x) => ({ x, t: PLANT })),
        bar,
      ).bar;
      const d = detectAt(xs[0]!, PLANT, b)!;
      const hit = d.fired && d.dir === (k.times > 1 ? 'up' : 'down') ? 1 : 0;
      add(bySize, sizeOf(site), hit);
      add(byGroup, groupOf(site), hit);
      if (i < oldSites) add(old, groupOf(site), oldRuleFires(site, r15, PLANT, PLANT + 1, plant).has(PLANT) ? 1 : 0);
    }
    out.bySize[k.name] = Object.fromEntries(SIZES.map((s) => [s, share(bySize[s] ?? [0, 0])]));
    out.byGroup[k.name] = Object.fromEntries(GROUPS.map((g) => [g, share(byGroup[g] ?? [0, 0])]));
    out.old[k.name] = Object.fromEntries(GROUPS.map((g) => [g, share(old[g] ?? [0, 0])]));
  }
  return out;
}

/** What one site's night costs: its series scored for the replay window, the budget, and the day judged. */
export function nightCost(): number {
  const r = rng(5);
  const sites = SITES.slice(0, 100);
  const xs = sites.map((site) => METRICS_OF(site).map((m) => seriesOf(site, m, r)));
  const t = N - 1;
  const started = performance.now();
  for (const series of xs) {
    const sc = series.map((s) => scored(s, t - 121));
    const { bar } = budgetAt(sc.map((x) => ({ x, t })));
    for (const x of sc) detectAt(x, t, bar);
  }
  return (performance.now() - started) / sites.length;
}
