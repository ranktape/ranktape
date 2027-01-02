import { shareOut, type PartId, type SearchPair, type WhyIn } from './why';

/** Made-up websites on Google whose truth is known (why.test.ts, scripts/claims.ts). Never used on a real one. */

/** The same numbers every run. */
export function dice(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  /** how many people did it, when `mean` do on average */
  const count = (mean: number): number => {
    if (mean > 50) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
    const end = Math.exp(-mean);
    let k = 0;
    for (let p = u(); p > end; p *= u()) k++;
    return k;
  };
  return { u, count };
}

const DAY = 86_400_000;
export const day = (n: number) => new Date(Date.parse('2026-10-26T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const WEEK = [1.2, 1.25, 1.2, 1.15, 1, 0.55, 0.65];
export const rate = (p: number) => 0.3 * p ** -1.1;

export interface World {
  /** what happens to the searches in the second period */
  people?: number;
  slip?: number;
  press?: number;
  /** how many of the searches it happens to */
  part?: number;
  /** a page Google drops */
  drops?: boolean;
  searches?: number;
  /** extra ups and downs of whole days, the same for every search */
  mood?: number;
}

/**
 * A made-up website over 56 days whose truth is known: every search's people, place and pull, then people at
 * random.
 */
export function world(seed: number, w: World = {}): { given: WhyIn; truth: Record<PartId, number> } {
  const { u, count } = dice(seed);
  const truth: Record<PartId, number> = { left: 0, place: 0, press: 0, demand: 0, joined: 0, small: 0 };
  const days = Array.from({ length: 56 }, (_, n) => ({ date: day(n), clicks: 0 }));
  const mood = days.map(() => Math.exp((w.mood ?? 0) * (u() - 0.5) * 2));
  const searches: SearchPair[] = [];
  const places: WhyIn['places'] = [];
  let gone = { c0: 0, c1: 0 };
  for (let k = 0; k < (w.searches ?? 60); k++) {
    const people = 20 + 400 * u() ** 3;
    const p0 = 1 + 8 * u();
    const pull = 0.6 + 0.8 * u();
    const hit = u() < (w.part ?? 1);
    const page = w.drops && k < 8 ? 'a.example/dropped' : `a.example/p${k % 12}`;
    const dropped = page.endsWith('dropped');
    const p1 = hit ? Math.min(10, Math.max(1, p0 + (w.slip ?? 0))) : p0;
    const many = hit ? (w.people ?? 1) : 1;
    const less = hit ? (w.press ?? 1) : 1;
    const [i0, i1] = [people * 4, people * 4 * many];
    if (dropped) truth.left -= i0 * rate(p0) * pull;
    else {
      const [a, b, c] = shareOut(i0, i1, rate(p0), rate(p1), pull, pull * less);
      truth.demand += a;
      truth.place += b;
      truth.press += c;
    }
    const s = { query: `q${k}`, page, c0: 0, c1: 0, i0: 0, i1: 0, p0, p1 };
    for (let n = 0; n < 56; n++) {
      const late = n >= 28;
      if (late && dropped) continue;
      const shown = count(((people * (late ? many : 1)) / 7) * WEEK[n % 7]! * mood[n]!);
      let clicks = 0;
      const r = rate(late ? p1 : p0) * pull * (late ? less : 1);
      for (let x = 0; x < shown; x++) if (u() < r) clicks++;
      days[n]!.clicks += clicks;
      s[late ? 'c1' : 'c0'] += clicks;
      s[late ? 'i1' : 'i0'] += shown;
    }
    places.push({ position: p0, clicks: s.c0, impressions: s.i0 }, { position: p1, clicks: s.c1, impressions: s.i1 });
    if (dropped) gone = { c0: gone.c0 + s.c0, c1: gone.c1 + s.c1 };
    else if (s.c0 + s.c1) searches.push(s);
  }
  return {
    given: {
      days,
      from: day(28),
      searches,
      moved: w.drops ? [{ page: 'a.example/dropped', to: 'left', ...gone }] : [],
      places,
    },
    truth,
  };
}
