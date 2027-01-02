import { expect, test } from 'bun:test';
import { clearSky } from './sky';

/** Thirty days across 0 to 1160; `tall` days reach the top, the rest stay low. */
const days = (...tall: number[]) =>
  Array.from({ length: 30 }, (_, i) => ({ x: i * 40, y: tall.includes(i) ? 60 : 250 }));
const FLOOR = 130;

test('a flat month: the whole sky is free', () => {
  expect(clearSky(days(), 0, 1160, FLOOR)).toEqual([0, 1160]);
});

test('one tall day: the wider side of it, clear of its face', () => {
  expect(clearSky(days(11), 0, 1160, FLOOR)).toEqual([460, 1160]);
  expect(clearSky(days(20), 0, 1160, FLOOR)).toEqual([0, 780]);
});

test('two tall days: the widest of the three stretches', () => {
  expect(clearSky(days(4, 24), 0, 1160, FLOOR)).toEqual([180, 940]);
});

test('days close together on a phone still leave room for a face', () => {
  const phone = Array.from({ length: 30 }, (_, i) => ({ x: 48 + i * 8, y: i === 11 ? 60 : 200 }));
  expect(clearSky(phone, 48, 290, 100)).toEqual([152, 290]);
});

test('it stays inside the chart, and nothing tall is ever inside the stretch', () => {
  for (let seed = 1; seed < 400; seed++) {
    const tops = days(...Array.from({ length: seed % 12 }, (_, k) => (seed * (k + 3) * 7) % 30));
    const [a, b] = clearSky(tops, 48, 1100, FLOOR);
    expect(a).toBeGreaterThanOrEqual(48);
    expect(b).toBeLessThanOrEqual(1100);
    expect(tops.filter((t) => t.y < FLOOR && t.x > a && t.x < b)).toEqual([]);
  }
});

test('no days: all of it. Every day tall: nothing', () => {
  expect(clearSky([], 0, 1000, FLOOR)).toEqual([0, 1000]);
  const [a, b] = clearSky(days(...Array.from({ length: 30 }, (_, i) => i)), 0, 1160, FLOOR);
  expect(b - a).toBe(0);
});
