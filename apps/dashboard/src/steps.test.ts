import { expect, test } from 'bun:test';
import { stepsOf } from './steps';

const WEEK = 7 * 86_400_000;
const line = (...dps: number[]) =>
  dps.map((dp, i) => ({
    at: Date.UTC(2027, 0, 1) - (dps.length - 1 - i) * WEEK,
    dp,
    people: Math.round(10 ** (dp / 10)),
  }));

test('each week starts where the last one ended, and the last one is now', () => {
  const { steps } = stepsOf(line(20, 21.5, 21, 24), 26);
  expect(steps.map((s) => [s.from, s.to])).toEqual([
    [20, 21.5],
    [21.5, 21],
    [21, 24],
  ]);
  expect(steps.at(-1)!.at).toBe(Date.UTC(2027, 0, 1));
});
test('only the newest, when there is room for fewer', () => {
  const { steps } = stepsOf(line(...Array.from({ length: 26 }, (_, i) => 20 + i / 10)), 12);
  expect(steps).toHaveLength(12);
  expect(steps.at(-1)!.to).toBe(22.5);
});
test('a tenth of a point never looks like a cliff, and nothing is drawn outside', () => {
  const { steps, low, high } = stepsOf(line(30, 30.1, 30), 26);
  expect(high - low).toBeCloseTo(4, 9);
  for (const s of steps) for (const v of [s.from, s.to]) expect(v >= low && v <= high).toBe(true);
  const small = stepsOf(line(0, 0, 1), 26);
  expect(small.low).toBe(0);
  expect(small.high).toBe(4);
});
test('a month is named once, where it starts', () => {
  const names = stepsOf(line(...Array.from({ length: 14 }, () => 20)), 26)
    .steps.map((s) => s.label)
    .filter(Boolean);
  expect(names).toEqual(['Oct', 'Nov', 'Dec', 'Jan']);
});
