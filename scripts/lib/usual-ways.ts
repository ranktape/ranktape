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
