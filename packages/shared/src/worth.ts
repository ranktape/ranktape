import { DIAL_POSITIONS, rateAt } from './whatif';

/**
 * What a search could bring this website, from nothing but the website itself: how often people press it at
 * each place on Google (whatif.ts), and what people who came from a search engine bought here. No table of
 * averages from other websites: those are wrong for nearly everybody. What isn't known is not said.
 */

/** People from search engines on this website, over the last WORTH_DAYS. */
export interface SearchMoney {
  visits: number;
  /** visits with a sale in them */
  sales: number;
  /** the money that stayed, in the website's own currency */
  money: number;
}

export interface Worth {
  /** the place on Google it is worked out for */
  place: number;
  /** visits a month more than today, standing there */
  visits: number;
  /**
   * what so many visits usually bring here in a month, likely lowest and highest (8 in 10). null: too few
   * sales to say
   */
  money: { low: number; high: number; sales: number } | null;
}

export const WORTH_DAYS = 90;
/** Under so many sales from search, a rate is mostly luck: then only the visits are said. */
export const WORTH_SALES = 5;
export const WORTH_VISITS = 200;
/** Near the top, and a place many pages reach. */
const AIM = 3;
/** 8 in 10. */
const Z = 1.2816;

/** The likely lowest and highest number of sales behind `n` seen ones (Byar's approximation for counts). */
export function likely(n: number): [number, number] {
  const at = (k: number, side: 1 | -1) => (k <= 0 ? 0 : k * (1 - 1 / (9 * k) + (side * Z) / (3 * Math.sqrt(k))) ** 3);
  return [Math.max(0, at(n, -1)), at(n + 1, 1)];
}

/** Two digits are all such a guess can carry: 1,234 is said as 1,200. */
const two = (n: number): number => {
  if (n < 10) return Math.round(n);
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / step) * step;
};

/** `curve`: the site's own clicks at each place (siteCurve). `now`: where it stands today, or null. */
export function worthOf(
  people: number | null,
  now: number | null,
  curve: Array<number | null>,
  from: SearchMoney | null,
): Worth | null {
  if (!people || people <= 0) return null;
  // The first place from the aim down that this website has really stood at, and only if it is better than
  // today.
  let place = now !== null && now < AIM + 0.5 ? 1 : AIM;
  while (place <= 10 && curve[place] == null) place++;
  const there = place <= 10 ? curve[place] : null;
  if (there == null || (now !== null && place > now - 1)) return null;
  let today = 0;
  if (now !== null && now <= DIAL_POSITIONS) {
    // Never stood there long enough to know: the nearest known place above it, which gets more. So the gain
    // is never said too big.
    let rate = rateAt(curve, now);
    for (let p = Math.floor(now); rate === null && p >= 1; p--) rate = curve[p] ?? null;
    today = rate ?? 0;
  }
  const visits = people * (there - today);
  if (visits < 1) return null;
  const paid = from && from.sales >= WORTH_SALES && from.visits >= WORTH_VISITS && from.money > 0;
  if (!paid) return { place, visits: two(visits), money: null };
  const each = from.money / from.sales;
  const [low, high] = likely(from.sales).map((n) => two(((n * each) / from.visits) * visits)) as [number, number];
  return { place, visits: two(visits), money: high >= 1 ? { low, high, sales: from.sales } : null };
}
