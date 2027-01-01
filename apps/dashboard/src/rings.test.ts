import { describe, expect, test } from 'bun:test';
import { RING_OPTS, dayAngle, polar, ringAt, ringLayout, saleDot } from './rings';

const whole = (people: number, days = 30) => ({ people, days, fromDay: 1, toDay: days });

describe('growth rings: where each ring sits', () => {
  test('the rings fill the circle exactly, from the core to the edge', () => {
    const g = ringLayout([whole(100), whole(300), whole(600)]);
    expect(g[0]!.inner).toBeCloseTo(RING_OPTS.core + RING_OPTS.gap);
    expect(g.at(-1)!.outer).toBeCloseTo(RING_OPTS.edge);
    for (let i = 1; i < g.length; i++) expect(g[i]!.inner).toBeCloseTo(g[i - 1]!.outer + RING_OPTS.gap);
  });

  test('a month with twice the people is a ring twice as thick above the floor', () => {
    const g = ringLayout([whole(100), whole(200)]);
    expect((g[1]!.width - RING_OPTS.floor) / (g[0]!.width - RING_OPTS.floor)).toBeCloseTo(2);
  });

  test('a month with nobody is still a ring at the floor', () => {
    const g = ringLayout([whole(0), whole(500)]);
    expect(g[0]!.width).toBeCloseTo(RING_OPTS.floor);
  });

  test('two years of rings still fit, each at least a little thick', () => {
    const g = ringLayout(Array.from({ length: 24 }, (_, i) => whole(i === 23 ? 100_000 : 1)));
    expect(g.at(-1)!.outer).toBeCloseTo(RING_OPTS.edge);
    expect(Math.min(...g.map((x) => x.width))).toBeGreaterThanOrEqual(RING_OPTS.floor - 1e-9);
  });

  test('the first month starts on its first day and this month stops at today', () => {
    const [first, now] = ringLayout([
      { people: 10, days: 31, fromDay: 17, toDay: 31 },
      { people: 10, days: 31, fromDay: 1, toDay: 23 },
    ]);
    expect(first!.a0).toBeCloseTo(16 / 31);
    expect(first!.a1).toBe(1);
    expect(now!.a0).toBe(0);
    expect(now!.a1).toBeCloseTo(23 / 31);
  });

  test('the 1st is just right of the top, the middle of the month at the bottom', () => {
    const [x1, y1] = polar(0, 0, 100, dayAngle(1, 30));
    expect(x1).toBeGreaterThan(0);
    expect(y1).toBeLessThan(-99);
    const [x, y] = polar(0, 0, 100, 0.5);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(100);
  });

  test('a pointer finds its ring, a gap belongs to the ring outside it, far outside finds none', () => {
    const g = ringLayout([whole(100), whole(100)]);
    expect(ringAt(g, g[0]!.mid)).toBe(0);
    expect(ringAt(g, g[0]!.outer + RING_OPTS.gap / 2)).toBe(1);
    expect(ringAt(g, 3)).toBe(0);
    expect(ringAt(g, RING_OPTS.edge + 40)).toBeNull();
  });

  test('a sale dot grows with sales but never past a thin ring', () => {
    expect(saleDot(1, 30)).toBe(2.5);
    expect(saleDot(40, 30)).toBe(4.5);
    expect(saleDot(40, 3)).toBeCloseTo(1.5);
    expect(saleDot(5, 6)).toBeCloseTo(2.7);
  });
});
