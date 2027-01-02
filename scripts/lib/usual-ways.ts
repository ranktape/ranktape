export const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const spread = (a: number[]) => {
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
};

/**
 * Welch's t-test at 5%, the one in every spreadsheet. The line for so few days, from the usual series around
 * 1.96.
 */
export function differ(a: number[], b: number[]): boolean {
  const [va, vb] = [spread(a) / a.length, spread(b) / b.length];
  if (va + vb === 0) return false;
  const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1));
  return Math.abs(mean(a) - mean(b)) / Math.sqrt(va + vb) > 1.96 + 2.372 / df + 2.822 / df ** 2 + 2.556 / df ** 3;
}

/**
 * A structural model of the days before: a level that wanders from day to day, a weekday pattern, and noise,
 * in logs, fitted by maximum likelihood. Its forecast is held against what came. This is what CausalImpact
 * does without a control series, with the weekday in it. Answers how many standard errors the days after lie
 * from the forecast; `gap`: days left out between the two.
 */
export function structural(before: number[], gap = 1): (after: number[]) => number {
  const logs = before.map((v) => Math.log(v + 0.5));
  // Counted back from the last day, so the pattern goes on into the days after.
  const day = (i: number) => (((i - logs.length) % 7) + 7) % 7;
  const pattern = Array.from({ length: 7 }, () => [0, 0]);
  for (let i = 3; i < logs.length - 3; i++) {
    const p = pattern[day(i)]!;
    p[0]! += logs[i]! - mean(logs.slice(i - 3, i + 4));
    p[1]!++;
  }
  const own = pattern.map(([sum, n]) => sum! / n!);
  const y = logs.map((v, i) => v - own[day(i)]!);
  /**
   * The local level model for one ratio of the two variances, with the size of the noise worked out from the
   * days themselves.
   */
  const run = (q: number) => {
    let [level, p, squares, logF] = [y[0]!, 1, 0, 0];
    for (let t = 1; t < y.length; t++) {
      const ahead = p + q;
      const f = ahead + 1;
      const miss = y[t]! - level;
      squares += miss ** 2 / f;
      logF += Math.log(f);
      level += (ahead / f) * miss;
      p = ahead / f;
    }
    const noise = squares / (y.length - 1);
    return { level, p, noise, cost: (y.length - 1) * Math.log(noise) + logF };
  };
  let [lo, hi] = [-14, 5];
  for (let i = 0; i < 40; i++) {
    const [a, b] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
    if (run(Math.exp(a)).cost < run(Math.exp(b)).cost) hi = b;
    else lo = a;
  }
  const q = Math.exp((lo + hi) / 2);
  const fit = run(q);
  return (after) => {
    const n = after.length;
    const came = mean(after.map((v, i) => Math.log(v + 0.5) - own[(gap + i) % 7]!));
    // The mean of n days of a level that goes on wandering: its variance is that of the mean of a random
    // walk.
    const wander = gap * q + (q * (n + 1) * (2 * n + 1)) / (6 * n);
    return (came - fit.level) / Math.sqrt(fit.noise * (fit.p + wander + 1 / n));
  };
}
