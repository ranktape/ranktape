/**
 * Simulated sites for testing release verdicts (proof.test.ts). Seeded, so every run gives the same numbers.
 *
 * Optional: one Google-style jump (a lasting move of N(0, 0.15)) landing from 30 days before the release to
 * 28 after.
 */

export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Marsaglia–Tsang, for shape ≥ 1. */
function gamma(rand: () => number, shape: number): number {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = gauss(rand);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function poisson(rand: () => number, mean: number): number {
  if (mean > 60) return Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss(rand)));
  const l = Math.exp(-mean);
  let k = 0;
  let p = rand();
  while (p > l) {
    k++;
    p *= rand();
  }
  return k;
}

const SIZE = 20;
const negbin = (rand: () => number, mean: number) => poisson(rand, (gamma(rand, SIZE) * mean) / SIZE);

export interface SimOptions {
  seed: number;
  /** usual visits a day */
  level: number;
  /** days before the release */
  history?: number;
  /** days after it */
  after?: number;
  /** the real change from the day after the release (0.2 = 20% more), on the touched pages or the whole site */
  lift?: number;
  /** the touched pages' share of visits; with it, the series is split into touched and untouched pages */
  share?: number;
  /** a Google-style jump somewhere near the release */
  shock?: boolean;
  /** drift of the log mean, per day */
  drift?: number;
}

interface SimSite {
  /** every visit, per day */
  total: number[];
  /** visits on the touched pages, and on the rest (only with `share`) */
  touched: number[];
  rest: number[];
  /** the release day's place in the arrays */
  release: number;
  /** where the Google-style jump landed, if any */
  shockDay: number | null;
}

export function simulate(o: SimOptions): SimSite {
  const rand = seeded(o.seed);
  const history = o.history ?? 182;
  const after = o.after ?? 28;
  const days = history + 1 + after;
  const release = history;
  const drift = o.drift ?? 0.02;
  const lift = o.lift ?? 0;
  const share = o.share ?? 0;
  const shockDay = o.shock ? release - 30 + Math.floor(rand() * 59) : null;
  const shockSize = o.shock ? 0.15 * gauss(rand) : 0;
  const total: number[] = [];
  const touched: number[] = [];
  const rest: number[] = [];
  let walk = 0;
  // The two sets of pages also drift apart a little by themselves.
  let apart = 0;
  for (let d = 0; d < days; d++) {
    walk += drift * gauss(rand);
    apart += 0.01 * gauss(rand);
    const weekend = d % 7 === 5 || d % 7 === 6 ? Math.log(0.8) : 0;
    const shock = shockDay !== null && d >= shockDay ? shockSize : 0;
    const spike = rand() < 0.01 ? 2 + 4 * rand() : 1;
    const base = o.level * Math.exp(walk + weekend + shock);
    const up = d > release ? 1 + lift : 1;
    if (!share) {
      const n = negbin(rand, base * spike * up);
      total.push(n);
      continue;
    }
    // A link lands on one page: on the touched ones as often as their share of visits.
    const onTouched = rand() < share;
    const t = negbin(rand, base * share * Math.exp(apart / 2) * up * (onTouched ? spike : 1));
    const u = negbin(rand, base * (1 - share) * Math.exp(-apart / 2) * (onTouched ? 1 : spike));
    touched.push(t);
    rest.push(u);
    total.push(t + u);
  }
  return { total, touched, rest, release, shockDay };
}

/**
 * What a shop sees in its visits: 3 in 10 come from Google, 6 in 100 from an AI, and 1.2 in 100 buy, for $9,
 * $29 or $79. Nothing else moves these numbers than the visits and chance.
 */
export function shopOf(visits: number[], seed: number): { google: number[]; ai: number[]; money: number[] } {
  const rand = seeded(seed * 7919);
  const price = () => {
    const r = rand();
    return r < 0.35 ? 9 : r < 0.9 ? 29 : 79;
  };
  return {
    google: visits.map((v) => poisson(rand, v * 0.3)),
    ai: visits.map((v) => poisson(rand, v * 0.06)),
    money: visits.map((v) => Array.from({ length: poisson(rand, v * 0.012) }, price).reduce((a, b) => a + b, 0)),
  };
}
