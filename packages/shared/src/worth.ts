import { DIAL_POSITIONS, rateAt } from './whatif';

export interface SearchMoney {
  visits: number;
  sales: number;
  money: number;
}

export interface Worth {
  place: number;
  visits: number;
  money: { low: number; high: number; sales: number } | null;
}

export const WORTH_DAYS = 90;
export const WORTH_SALES = 5;
export const WORTH_VISITS = 200;
const AIM = 3;
const Z = 1.2816;

export function likely(n: number): [number, number] {
  const at = (k: number, side: 1 | -1) => (k <= 0 ? 0 : k * (1 - 1 / (9 * k) + (side * Z) / (3 * Math.sqrt(k))) ** 3);
  return [Math.max(0, at(n, -1)), at(n + 1, 1)];
}

const two = (n: number): number => {
  if (n < 10) return Math.round(n);
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / step) * step;
};

export function worthOf(
  people: number | null,
  now: number | null,
  curve: Array<number | null>,
  from: SearchMoney | null,
): Worth | null {
  if (!people || people <= 0) return null;
  let place = now !== null && now < AIM + 0.5 ? 1 : AIM;
  while (place <= 10 && curve[place] == null) place++;
  const there = place <= 10 ? curve[place] : null;
  if (there == null || (now !== null && place > now - 1)) return null;
  let today = 0;
  if (now !== null && now <= DIAL_POSITIONS) {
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
