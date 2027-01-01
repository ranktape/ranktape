import { expect, test } from 'bun:test';
import { groupingOf, TOGETHER } from './stats';

test('each split is told apart by its own mark', () => {
  expect([0, 1, 2].map((i) => groupingOf(i, 3))).toEqual([3, 5, 6]);
  expect(TOGETHER.map((_, i) => groupingOf(i))).toEqual([15, 23, 27, 29, 30]);
  expect(new Set(TOGETHER.map((_, i) => groupingOf(i))).size).toBe(TOGETHER.length);
});
