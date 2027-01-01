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
  level: number;
  history?: number;
  after?: number;
  lift?: number;
  share?: number;
  shock?: boolean;
  drift?: number;
}

interface SimSite {
  total: number[];
  touched: number[];
  rest: number[];
  release: number;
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
    const onTouched = rand() < share;
    const t = negbin(rand, base * share * Math.exp(apart / 2) * up * (onTouched ? spike : 1));
    const u = negbin(rand, base * (1 - share) * Math.exp(-apart / 2) * (onTouched ? 1 : spike));
    touched.push(t);
    rest.push(u);
    total.push(t + u);
  }
  return { total, touched, rest, release, shockDay };
}
