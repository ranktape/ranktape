import { describe, expect, test } from 'bun:test';
import { siteCurve } from './whatif';
import { likely, worthOf, type SearchMoney } from './worth';

/** A website shown a thousand times at each of these places. */
const curve = siteCurve([
  { position: 1, clicks: 280, impressions: 1000 },
  { position: 3, clicks: 100, impressions: 1000 },
  { position: 8, clicks: 20, impressions: 1000 },
]);
const shop: SearchMoney = { visits: 2000, sales: 40, money: 1200 };

describe('what a search is worth to this website', () => {
  test('its own clicks at third place, and its own sales', () => {
    // 1,000 people, 10% press it: 100 visits. 2% of them buy, for 30 each: 60 a month, give or take.
    const w = worthOf(1000, null, curve, shop)!;
    expect([w.place, w.visits]).toEqual([3, 100]);
    expect(w.money!.low).toBeGreaterThan(40);
    expect(w.money!.low).toBeLessThan(60);
    expect(w.money!.high).toBeGreaterThan(60);
    expect(w.money!.high).toBeLessThan(85);
  });

  test('only what is more than today counts', () => {
    expect(worthOf(1000, 8, curve, null)!.visits).toBe(80);
    expect(worthOf(1000, 15, curve, null)!.visits).toBe(80);
    // Third already: the next step is the first place.
    expect(worthOf(1000, 3.2, curve, null)).toMatchObject({ place: 1 });
    expect(worthOf(1000, 1, curve, shop)).toBeNull();
  });

  test('few sales: the visits are said, the money is not', () => {
    for (const few of [
      null,
      { visits: 2000, sales: 4, money: 400 },
      { visits: 150, sales: 9, money: 400 },
      { visits: 2000, sales: 9, money: -20 },
    ])
      expect(worthOf(1000, null, curve, few)).toEqual({ place: 3, visits: 100, money: null });
  });

  test('a place this website never stood at is never promised', () => {
    const low = siteCurve([{ position: 7, clicks: 30, impressions: 1000 }]);
    expect(worthOf(1000, null, low, null)).toEqual({ place: 7, visits: 30, money: null });
    expect(worthOf(1000, 7, low, null)).toBeNull();
    expect(worthOf(1000, null, siteCurve([]), shop)).toBeNull();
    expect(worthOf(1000, null, siteCurve([{ position: 14, clicks: 5, impressions: 1000 }]), shop)).toBeNull();
  });

  test('nobody known to search it: nothing is said', () => {
    for (const n of [null, 0, -3]) expect(worthOf(n, null, curve, shop)).toBeNull();
    expect(worthOf(5, null, curve, shop)).toBeNull();
  });

  test('the range narrows with more sales, and holds 8 of 10 draws', () => {
    const wide = (n: number) => likely(n)[1] / likely(n)[0];
    expect(wide(5)).toBeGreaterThan(wide(50));
    // Drawn 4,000 times with a true 12: the range behind what was seen holds 12 about 8 times in 10.
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let held = 0;
    for (let i = 0; i < 4000; i++) {
      let k = 0;
      for (let p = rnd(); p > Math.exp(-12); p *= rnd()) k++;
      const [lo, hi] = likely(k);
      if (lo <= 12 && 12 <= hi) held++;
    }
    expect(held / 4000).toBeGreaterThan(0.78);
    expect(held / 4000).toBeLessThan(0.9);
  });
});
