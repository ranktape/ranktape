import { expect, test } from 'bun:test';
import { CONE_MIN_DAYS, cone, coneDays, middle, sameDayLastWeek, scoreOf, weekdayShares } from './forecast';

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
function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

function site(r: () => number, days = 182): number[] {
  const base = Math.exp(Math.log(5) + r() * Math.log(400));
  const week = Array.from({ length: 7 }, () => 0.6 + r() * 0.8);
  let level = Math.log(base);
  const out: number[] = [];
  for (let t = 0; t < days; t++) {
    level += 0.03 * normal(r);
    const spike = r() < 0.015 ? 2 + r() * 3 : 1;
    const mean = Math.exp(level + 0.15 * normal(r)) * week[t % 7]! * spike;
    out.push(poisson(r, mean));
  }
  return out;
}

test('the backtest: on 150 made-up sites the 80% and 95% bands hold within 3 points of their promise, and beat "same day last week"', () => {
  const r = rng(7);
  let checked = 0;
  let in80 = 0;
  let in95 = 0;
  let miss = 0;
  let plain = 0;
  for (let i = 0; i < 150; i++) {
    const s = scoreOf(site(r), 14)!;
    checked += s.checked;
    in80 += s.in80 * s.checked;
    in95 += s.in95 * s.checked;
    miss += s.miss * s.checked;
    plain += s.plainMiss * s.checked;
  }
  const c80 = in80 / checked;
  const c95 = in95 / checked;
  console.log(
    `backtest: ${checked} forecasts, 80% band held ${(c80 * 100).toFixed(1)}%, 95% band held ${(c95 * 100).toFixed(1)}%, middle missed by ${(miss / checked).toFixed(1)} a day against ${(plain / checked).toFixed(1)} for same day last week`,
  );
  expect(checked).toBeGreaterThan(100_000);
  expect(Math.abs(c80 - 0.8)).toBeLessThanOrEqual(0.03);
  expect(Math.abs(c95 - 0.95)).toBeLessThanOrEqual(0.03);
  expect(miss).toBeLessThan(plain);
}, 60_000);

test("the site's own week: a site quiet on one weekday gets that day low in the cone", () => {
  const y = Array.from({ length: 70 }, (_, t) => (t % 7 === 3 ? 20 : 100));
  const share = weekdayShares(y);
  expect(share[3]).toBeLessThan(0.3);
  expect(share.reduce((a, b) => a + b, 0)).toBeCloseTo(7);
  const next = middle(y, y.length - 1, 7);
  const quiet = next.findIndex((v) => v < 40);
  expect((y.length + quiet) % 7).toBe(3);
  expect(sameDayLastWeek(y, y.length - 1, 7)).toEqual(y.slice(-7));
});

test('a steady site gets a narrow cone, a jumpy one a wide cone; bands are ordered and never below zero', () => {
  const r = rng(3);
  const steady = Array.from({ length: 120 }, () => 200 + Math.round(4 * normal(r)));
  const jumpy = Array.from({ length: 120 }, () => Math.max(0, Math.round(200 * Math.exp(0.6 * normal(r)))));
  const width = (y: number[]) => coneDays(y, 7)!.reduce((a, d) => a + (d.hi80 - d.lo80), 0) / 7;
  expect(width(steady)).toBeLessThan(width(jumpy) / 5);
  for (const d of coneDays(jumpy, 14)!) {
    expect(d.lo95).toBeGreaterThanOrEqual(0);
    expect(d.lo95 <= d.lo80 && d.lo80 <= d.hi80 && d.hi80 <= d.hi95).toBe(true);
  }
});

test('too few days: no cone, rather than a guess', () => {
  expect(cone(Array(CONE_MIN_DAYS - 1).fill(10))).toBeNull();
  const c = cone(
    Array.from({ length: 63 }, (_, t) => 50 + (t % 7)),
    14,
  )!;
  expect(c.days.length).toBe(14);
  expect(c.score!.checked).toBeGreaterThan(0);
});

test('one launch day does not blow the cone up: a site that had a day four times its usual still gets a readable band', () => {
  const launch = [
    150, 150, 168, 197, 207, 183, 243, 234, 147, 160, 239, 211, 195, 208, 228, 184, 191, 235, 220, 268, 223, 237, 200,
    169, 274, 235, 214, 261, 233, 187, 211, 229, 244, 260, 268, 280, 194, 222, 229, 294, 313, 283, 300, 192, 223, 291,
    319, 314, 325, 282, 204, 200, 295, 269, 293, 290, 339, 200, 187, 347, 343, 277, 284, 350, 246, 198, 285, 309, 324,
    272, 353, 1179, 584, 455, 288, 293, 539, 415, 262, 229, 353, 414, 427, 357, 420, 293, 250, 360, 398,
  ];
  const days = coneDays(launch, 14)!;
  for (const d of days) {
    expect([d.h, d.hi80 / d.mid < 2]).toEqual([d.h, true]);
    expect([d.h, d.hi95 / d.mid < 8]).toEqual([d.h, true]);
    expect([d.h, d.lo80 > 0]).toEqual([d.h, true]);
  }
});
