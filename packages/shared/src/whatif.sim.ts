import { normal } from './forecast.sim';
import type { SearchStretch } from './whatif';

/**
 * Made-up searches to try the dial on (whatif.test.ts, scripts/claims.ts). Never used on a real website's
 * numbers.
 */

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

/**
 * A made-up site's searches over 12 stretches of 28 days: its own click curve (steeper or flatter, a drop on
 * page two), each search with its own pull (a better or worse title) and its own demand that wanders, and a
 * position that drifts and now and then jumps. Page two is shown to far fewer people.
 */
export function madeUpSearches(r: () => number, searches = 250, stretches = 12): SearchStretch[] {
  const top = 0.15 + r() * 0.25;
  const steep = 1 + r() * 0.6;
  const ctr = (p: number) => top * Math.max(1, p) ** -steep * (p > 10.5 ? 0.4 : 1);
  const out: SearchStretch[] = [];
  for (let q = 0; q < searches; q++) {
    const demand = Math.exp(Math.log(30) + 1.3 * normal(r));
    const pull = Math.exp(0.4 * normal(r));
    let pos = 1 + r() * 25;
    let level = 0;
    for (let w = stretches - 1; w >= 0; w--) {
      pos = Math.min(40, Math.max(1, pos + (r() < 0.1 ? (r() < 0.5 ? -4 : 4) : 1.2 * normal(r))));
      level += 0.15 * normal(r);
      const shown = poisson(r, demand * Math.exp(level + 0.2 * normal(r)) * (pos <= 10.5 ? 1 : 0.15));
      const clicks = poisson(r, shown * ctr(pos) * pull);
      if (shown) out.push({ key: `q${q}`, w, clicks, impressions: shown, position: Math.round(pos * 10) / 10 });
    }
  }
  return out;
}
