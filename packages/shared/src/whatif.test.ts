import { expect, test } from 'bun:test';
import {
  CURVE_MIN_IMPRESSIONS,
  DIAL_POSITIONS,
  dialCurve,
  dialScore,
  guess,
  movesOf,
  rangeFor,
  rangeOf,
  siteCurve,
  withRange,
  type SearchStretch,
} from './whatif';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}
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

function site(r: () => number, searches = 250, stretches = 12): SearchStretch[] {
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

test("the backtest: on 100 made-up sites, the dial's likely range holds about 80% of real moves it never saw", () => {
  const r = rng(11);
  let checked = 0;
  let inside = 0;
  let climbs = 0;
  let climbsIn = 0;
  for (let i = 0; i < 100; i++) {
    const made = site(r);
    const s = dialScore(made);
    const c = dialScore(made, (v) => v.p0 > 4 && v.p1 <= 3.5);
    if (s) {
      checked += s.checked;
      inside += s.in80 * s.checked;
    }
    if (c) {
      climbs += c.checked;
      climbsIn += c.in80 * c.checked;
    }
  }
  const held = inside / checked;
  const heldClimbs = climbsIn / climbs;
  console.log(
    `dial backtest: ${checked} moves checked, the likely range held ${(held * 100).toFixed(1)}%; ${climbs} climbs into the top 3, held ${(heldClimbs * 100).toFixed(1)}%`,
  );
  expect(checked).toBeGreaterThan(20_000);
  expect(Math.abs(held - 0.8)).toBeLessThanOrEqual(0.03);
  expect(climbs).toBeGreaterThan(1_000);
  expect(Math.abs(heldClimbs - 0.8)).toBeLessThanOrEqual(0.03);
}, 60_000);

test("the site's own curve: measured where shown enough, never rising, unknown where it never was", () => {
  const rows = [
    { position: 1, clicks: 60, impressions: 300 },
    { position: 2, clicks: 50, impressions: 400 },
    { position: 3, clicks: 80, impressions: 500 },
    { position: 6, clicks: 10, impressions: 400 },
    { position: 9, clicks: 5, impressions: CURVE_MIN_IMPRESSIONS - 1 },
  ];
  const c = siteCurve(rows);
  expect(c[1]).toBeCloseTo(0.2);
  expect(c[2]!).toBeCloseTo(130 / 900);
  expect(c[3]!).toBeCloseTo(130 / 900);
  for (let p = 2; p <= 6; p++) expect(c[p]!).toBeLessThanOrEqual(c[p - 1]!);
  expect(c[4]! < c[3]! && c[4]! > c[6]!).toBe(true);
  expect(c[9]).toBeNull();
  expect(c[DIAL_POSITIONS]).toBeNull();
  expect(guess(c, 6, 10, 400, 9)).toBeNull();
});

test('a search keeps its own pull: twice the usual clicks at its spot, twice the usual at the new one', () => {
  const c = siteCurve([
    { position: 1, clicks: 300, impressions: 1000 },
    { position: 5, clicks: 50, impressions: 1000 },
  ]);
  const usual = guess(c, 5, 50, 1000, 1)!;
  const strong = guess(c, 5, 100, 1000, 1)!;
  expect(usual).toBeCloseTo(300, 0);
  expect(strong / usual).toBeGreaterThan(1.9);
  expect(guess(c, 5, 1, 10, 1)! / guess(c, 5, 0.5, 10, 1)!).toBeLessThan(1.2);
});

test('too few past moves: no likely range, rather than a made-up one', () => {
  const c = siteCurve([
    { position: 1, clicks: 300, impressions: 1000 },
    { position: 5, clicks: 50, impressions: 1000 },
  ]);
  const few = Array.from({ length: 19 }, (_, i) => ({
    key: `q${i}`,
    w: 0,
    p0: 5,
    c0: 5,
    i0: 100,
    p1: 1,
    c1: 30,
    i1: 100,
  }));
  expect(rangeFor(rangeOf(c, few), c, 5, 1)).toBeNull();
  const enough = [...few, { key: 'q19', w: 0, p0: 5, c0: 5, i0: 100, p1: 1, c1: 30, i1: 100 }];
  const r = rangeFor(rangeOf(c, enough), c, 5, 1)!;
  const b = withRange(guess(c, 5, 5, 100, 1)!, r);
  expect(b.lo <= b.mid && b.mid <= b.hi).toBe(true);
});

test('a move is the same search two stretches in a row, a position or more apart; the newest curve is what the dial uses', () => {
  const s: SearchStretch[] = [
    { key: 'a', w: 2, clicks: 5, impressions: 100, position: 8 },
    { key: 'a', w: 1, clicks: 9, impressions: 100, position: 6.5 },
    { key: 'a', w: 0, clicks: 9, impressions: 100, position: 6.2 },
    { key: 'b', w: 3, clicks: 1, impressions: 50, position: 12 },
    { key: 'b', w: 1, clicks: 4, impressions: 50, position: 7 },
  ];
  const m = movesOf(s);
  expect(m.map((v) => `${v.key}${v.w}`)).toEqual(['a1']);
  expect(m[0]).toMatchObject({ p0: 8, p1: 6.5, c0: 5, c1: 9 });
  expect(dialCurve([...s, { key: 'old', w: 3, clicks: 100, impressions: 1000, position: 1 }])[1]).toBeNull();
});

test('a climb from page two onto page one borrows nothing: with fewer than 20 of them on the site, no range', () => {
  const c = siteCurve([
    { position: 2, clicks: 200, impressions: 1000 },
    { position: 8, clicks: 30, impressions: 1000 },
    { position: 14, clicks: 4, impressions: 1000 },
  ]);
  const within = Array.from({ length: 40 }, (_, i) => ({
    key: `w${i}`,
    w: 1,
    p0: 8,
    c0: 30,
    i0: 1000,
    p1: 2,
    c1: 200 + i,
    i1: 1000,
  }));
  const onto = Array.from({ length: 19 }, (_, i) => ({
    key: `o${i}`,
    w: 1,
    p0: 14,
    c0: 4,
    i0: 1000,
    p1: 8,
    c1: 60 + i,
    i1: 1000,
  }));
  expect(rangeFor(rangeOf(c, [...within, ...onto]), c, 8, 2)).not.toBeNull();
  expect(rangeFor(rangeOf(c, [...within, ...onto]), c, 14, 8)).toBeNull();
  const r = rangeFor(
    rangeOf(c, [...within, ...onto, { key: 'o19', w: 1, p0: 14, c0: 4, i0: 1000, p1: 8, c1: 79, i1: 1000 }]),
    c,
    14,
    8,
  )!;
  const b = withRange(guess(c, 14, 4, 1000, 8)!, r);
  expect(b.mid).toBeGreaterThan(1.8 * guess(c, 14, 4, 1000, 8)!);
});
