import { expect, test } from 'bun:test';
import { Wake, type Push } from './wake';

/** The mountain's ground on a computer and on a phone (terrain.ts, `theMountain`). */
const COMPUTER = [150, 118] as const;
const PHONE = [96, 92] as const;
const FRAME = 1 / 60;
const run = (w: Wake, seconds: number, push: Push | null, frame = FRAME) => {
  let alive = false;
  for (let t = 0; t < seconds; t += frame) alive = w.step(frame, push);
  return alive;
};
const at = (w: Wake, x: number, z: number) =>
  w.up[Math.round(z + (w.rows - 1) / 2) * w.cols + Math.round(x + (w.cols - 1) / 2)]!;
const most = (w: Wake) => w.up.reduce((n, v) => Math.max(n, Math.abs(v)), 0);

test('nobody touches it: nothing moves, and nothing is worked out', () => {
  const w = new Wake(...COMPUTER);
  expect(run(w, 1, null)).toBe(false);
  expect(most(w)).toBe(0);
});

test('a hand that rests lifts the needles under it, softly, and they stay up without running away', () => {
  for (const [wide, deep] of [COMPUTER, PHONE]) {
    const w = new Wake(wide, deep);
    const hand = { x: 2, z: 1, much: 1 };
    run(w, 1.5, hand);
    const up = at(w, 2, 1);
    expect(up).toBeGreaterThan(2);
    expect(up).toBeLessThan(4);
    run(w, 12, hand);
    expect(Math.abs(at(w, 2, 1) - up)).toBeLessThan(0.2);
    expect(most(w)).toBeLessThan(4);
  }
});

test('it runs outwards: far from the hand the water comes later, and lower', () => {
  const w = new Wake(...COMPUTER);
  run(w, 0.1, { x: 0, z: 0, much: 1 });
  expect(Math.abs(at(w, 20, 0))).toBeLessThan(0.01);
  let [first, high] = [0, 0];
  for (let t = 0.1; t < 2.5; t += FRAME) {
    w.step(FRAME, null);
    const here = at(w, 20, 0);
    if (!first && Math.abs(here) > 0.01) first = t;
    high = Math.max(high, here);
  }
  expect(first).toBeGreaterThan(0.4);
  expect(first).toBeLessThan(1.4);
  expect(high).toBeGreaterThan(0.01);
  expect(high).toBeLessThan(0.6);
});

test('the same on a quick screen and on a slow one', () => {
  const highs = [1 / 120, 1 / 60, 1 / 30].map((frame) => {
    const w = new Wake(...COMPUTER);
    run(w, 1, { x: 0, z: 0, much: 1 }, frame);
    return at(w, 0, 0);
  });
  expect(Math.max(...highs) - Math.min(...highs)).toBeLessThan(0.25);
});

test('the hand leaves: a few seconds later all is quiet, to the last needle', () => {
  const w = new Wake(...COMPUTER);
  for (let t = 0; t < 1.2; t += FRAME) w.step(FRAME, { x: -30 + t * 50, z: 5, much: 1 });
  expect(most(w)).toBeGreaterThan(0.8);
  expect(run(w, 6, null)).toBe(false);
  expect(most(w)).toBe(0);
});

test('at the edge, far outside, and after a computer slept, nothing breaks', () => {
  const w = new Wake(...COMPUTER);
  for (const [x, z] of [
    [-90, -70],
    [90, 70],
    [500, 0],
  ] as const)
    w.step(3, { x, z, much: 3 });
  run(w, 1, { x: 74, z: 58, much: 3 });
  expect(w.up.every(Number.isFinite)).toBe(true);
  expect(most(w)).toBeLessThan(16);
});
