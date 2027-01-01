import { describe, expect, test } from 'bun:test';
import { along, balls, moveOf, names, nextWords, ROAD, stairs } from './climb';
import type { Climb, Dot } from './standing';

const dot = (q: string, place: number, was: number | null = place, shown = 100): Dot => ({
  q,
  place,
  was,
  shown,
  clicks: 1,
  page: '/',
});

describe('the climb, drawn', () => {
  test('the road has no gap and rises all the way to first place', () => {
    expect(ROAD.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
    const all = stairs(1000, 300);
    for (let i = 1; i < all.length; i++) {
      expect(all[i]!.x).toBeCloseTo(all[i - 1]!.x + all[i - 1]!.w);
      expect(all[i]!.y).toBeLessThan(all[i - 1]!.y);
      expect(ROAD[i]!.from).toBe(ROAD[i - 1]!.to);
    }
  });

  test('a better place is always further right, from the back pages to the top', () => {
    const all = stairs(1000, 300);
    const xs = [60, 33, 21, 20.4, 15, 10.6, 10.4, 7, 3.6, 3.4, 2, 1.4, 1].map((p) => along(p, all).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!);
    expect(along(10.4, all).stair.id).toBe('one');
    expect(along(10.6, all).stair.id).toBe('two');
    expect(along(1, all).stair.id).toBe('first');
    expect(along(95, all).stair.id).toBe('back');
  });

  test('every ball stays in the picture, on or above its own step, and none covers another', () => {
    const dots = Array.from({ length: 60 }, (_, i) =>
      dot(`search ${i}`, 1 + ((i * 37) % 300) / 10, null, 1 + ((i * 7919) % 4000)),
    );
    const out = balls(dots, 1000, 300, 22);
    const all = stairs(1000, 300);
    expect(out.length).toBe(60);
    for (const b of out) {
      expect(b.x - b.r).toBeGreaterThanOrEqual(-0.01);
      expect(b.x + b.r).toBeLessThanOrEqual(1000.01);
      expect(b.y + b.r).toBeLessThanOrEqual(along(b.place, all).stair.y);
      expect(b.y - b.r).toBeGreaterThanOrEqual(0);
    }
    let touching = 0;
    for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++)
        if (Math.hypot(out[i]!.x - out[j]!.x, out[i]!.y - out[j]!.y) < out[i]!.r + out[j]!.r - 0.5) touching++;
    expect(touching).toBe(0);
  });

  test('the words in the sky keep their room, and no name is written over them or over the flag', () => {
    const dots = Array.from({ length: 30 }, (_, i) => dot(`search ${i}`, 11 + (i % 10), null, 900 - i * 20));
    const out = balls(dots, 1000, 316, 31, 96);
    for (const b of out) expect(b.y - b.r).toBeGreaterThanOrEqual(96);
    const flag = { l: 930, r: 980, t: 40, b: 100 };
    const top = balls([dot('invoice', 1, 2, 900)], 1000, 316, 31);
    const box = names(top, 1000, 7.4, 5, [{ ...flag, l: 0, r: 1000, t: 0, b: 316 }]);
    expect(box).toEqual([]);
    expect(names(top, 1000).length).toBe(1);
  });

  test('half a place is a wobble, not a move', () => {
    expect([
      moveOf(dot('a', 5, 5.4)),
      moveOf(dot('a', 5, 5.6)),
      moveOf(dot('a', 5, 4)),
      moveOf(dot('a', 5, null)),
    ]).toEqual(['same', 'up', 'down', 'new']);
  });

  test('names never cover each other, and what comes next is said in places', () => {
    const near = balls(
      [dot('gst invoice', 12, 12, 900), dot('free invoice', 12.1, 12, 800), dot('invoice app', 5, 5, 700)],
      1000,
      300,
      22,
    );
    const said = names(near, 1000);
    expect(said.length).toBeGreaterThanOrEqual(2);
    const climb = (d: Dot, into: 'one' | 'three' | 'first') => ({ next: { ...d, into } }) as Climb;
    expect(nextWords(climb(dot('gst invoice', 12.6), 'one'))).toEqual({
      q: 'gst invoice',
      to: 10,
      title: 'Closest to page one',
      line: '3 places to go',
    });
    expect(nextWords(climb(dot('a', 3.6), 'three'))).toEqual({
      q: 'a',
      to: 3,
      title: 'Closest to the top three',
      line: 'One place to go',
    });
    expect(nextWords({ next: null } as Climb)).toBeNull();
  });
});
