import { describe, expect, test } from 'bun:test';
import { across, jump, marked, nudge, pile, step, upward, type Grain, type Look, type Pit } from './falling';

const PIT: Pit = { left: 40, right: 600, top: 400, floor: 446 };
const LOOK: Look = { mesh: 380, big: 5, small: 3 };
const grain = (more: Partial<Grain> = {}): Grain => ({
  hx: 200,
  hy: 150,
  rx: 220,
  ry: 440,
  x: 200,
  y: 150,
  vx: 0,
  vy: 0,
  r: 5,
  stays: true,
  wait: 0,
  through: false,
  lying: false,
  ...more,
});
/** Runs one until it rests, at 60 pictures a second. Seconds it took. */
const run = (g: Grain, pluck?: (x: number) => void): number => {
  let n = 0;
  while (step(g, 1 / 60, LOOK, pluck)) if (++n > 600) throw new Error('never rests');
  return n / 60;
};

describe('where a search sits', () => {
  test('the first places have most of the room, and nothing leaves the picture', () => {
    for (const narrow of [false, true]) {
      expect([across(1, narrow), across(90, narrow), across(300, narrow), across(0, narrow)]).toEqual([0, 1, 1, 0]);
      expect(across(4, narrow) - across(1, narrow)).toBeGreaterThan(across(40, narrow) - across(21, narrow));
      // Further down Google's list is always further right, over every edge.
      for (let p = 1; p < 90; p += 0.1) expect(across(p + 0.1, narrow)).toBeGreaterThan(across(p, narrow));
    }
    expect([upward(1, 1, 5000), upward(5000, 1, 5000), upward(7, 7, 900)]).toEqual([0, 1, 0]);
    // Ten times as often is the same step up, wherever it is.
    expect(upward(1000, 10, 10_000) - upward(100, 10, 10_000)).toBeCloseTo(upward(100, 10, 10_000));
    for (const odd of [upward(0, 0, 0), upward(5, 5, 5), upward(1, 40, 3)]) expect(odd >= 0 && odd <= 1).toBe(true);
  });
  test('two searches shown once don’t sit on one another, and each stays where it was', () => {
    expect(nudge('gst invoice', 1)).toBe(nudge('gst invoice', 1));
    const all = Array.from({ length: 200 }, (_, i) => nudge(`search ${i}`, 1));
    expect(new Set(all).size).toBeGreaterThan(150);
    expect(Math.max(...all.map(Math.abs))).toBeLessThanOrEqual(1);
  });
});

describe('the heap', () => {
  test('everyone has a place of their own inside the pit, however many fall', () => {
    for (const n of [0, 1, 7, 127, 1200, 5000]) {
      const { at, pitch } = pile(
        Array.from({ length: n }, (_, i) => 40 + ((i * 97) % 560)),
        PIT,
      );
      expect(at).toHaveLength(n);
      expect(new Set(at.map((p) => p.map((v) => v.toFixed(2)).join())).size).toBe(n);
      for (const [x, y] of at) {
        expect(x).toBeGreaterThan(PIT.left);
        expect(x).toBeLessThan(PIT.right);
        expect(y).toBeLessThan(PIT.floor);
        expect(y).toBeGreaterThan(PIT.top - 0.01);
      }
      if (n > 1000) expect(pitch).toBeLessThan(6);
    }
  });
  test('many on one spot make a hill with sides, not a tower', () => {
    const { at } = pile(
      Array.from({ length: 60 }, () => 300),
      PIT,
    );
    // Row by row from the ground up, each is as wide as the one under it, or narrower.
    const rows = new Map<number, number>();
    for (const [, y] of at) rows.set(Math.round(y * 10), (rows.get(Math.round(y * 10)) ?? 0) + 1);
    const wide = [...rows].sort((a, b) => b[0] - a[0]).map(([, n]) => n);
    expect(wide.length).toBeGreaterThan(3);
    expect(wide[0]).toBeGreaterThan(9);
    wide.slice(1).forEach((n, i) => expect(n).toBeLessThanOrEqual(wide[i]!));
  });
  test('dropped at the very edge, or outside it, still lands inside', () => {
    for (const [x] of pile([-50, 40, 600, 9999], PIT).at) expect(x > PIT.left && x < PIT.right).toBe(true);
  });
});

describe('falling and coming back', () => {
  test('one that doesn’t fit falls through the mesh once and comes to rest in the heap, in under a second', () => {
    const g = grain({ stays: false });
    const at: number[] = [];
    expect(run(g, (x) => at.push(Math.round(x)))).toBeLessThan(1);
    expect([g.x, g.y, g.r, g.lying]).toEqual([220, 440, 3, true]);
    expect(at).toEqual([200]);
  });
  test('taken back, it rises to its own place without shooting past it', () => {
    const g = grain({ stays: false });
    run(g);
    g.stays = true;
    let highest = Infinity;
    let n = 0;
    while (step(g, 1 / 60, LOOK)) {
      highest = Math.min(highest, g.y);
      if (++n > 600) throw new Error('never rests');
    }
    expect(n / 60).toBeLessThan(0.9);
    expect([g.x, g.y, g.r]).toEqual([200, 150, 5]);
    expect(highest).toBeGreaterThan(149);
  });
  test('a second press while it falls changes its mind in the air, from where it is', () => {
    const g = grain({ stays: false });
    for (let i = 0; i < 12; i++) step(g, 1 / 60, LOOK);
    const y = g.y;
    expect(y).toBeGreaterThan(160);
    g.stays = true;
    step(g, 1 / 60, LOOK);
    expect(Math.abs(g.y - y)).toBeLessThan(12);
    run(g);
    expect(g.y).toBe(150);
  });
  test('a slow computer’s long moment doesn’t throw it out of the picture', () => {
    for (const stays of [true, false]) {
      const g = grain({ stays, x: 260, y: 300 });
      for (let i = 0; i < 200; i++) {
        step(g, 1 / 30, LOOK);
        expect(g.y).toBeGreaterThan(100);
        expect(g.y).toBeLessThanOrEqual(440);
      }
    }
  });
  test('less motion asked for: it is simply there', () => {
    const g = grain({ stays: false });
    jump(g, LOOK);
    expect([g.x, g.y, g.r]).toEqual([220, 440, 3]);
    expect(step(g, 1 / 60, LOOK)).toBe(false);
  });
});

test('the server’s bits are read in the dots’ own order', () => {
  // 0b00000101, 0b00000010
  const on = btoa(String.fromCharCode(5, 2));
  expect(marked(on, 11).map(Number).join('')).toBe('10100000010');
  expect(marked('', 3)).toEqual([false, false, false]);
});
