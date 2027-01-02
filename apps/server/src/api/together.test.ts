import { expect, test } from 'bun:test';
import { groupingOf, TOGETHER } from './stats';

/**
 * Home's common splits come from one read with GROUPING SETS. ClickHouse marks each row with
 * grouping(channel, source, entry_path, country, device): a bit for each, set when the row is NOT split by
 * it, the first one the top bit. On ClickHouse 26.10, grouping(a, b, c) gave 3, 5 and 6 for the splits by a,
 * b and c (the same rule as below).
 */
test('each split is told apart by its own mark', () => {
  expect([0, 1, 2].map((i) => groupingOf(i, 3))).toEqual([3, 5, 6]);
  expect(TOGETHER.map((_, i) => groupingOf(i))).toEqual([15, 23, 27, 29, 30]);
  expect(new Set(TOGETHER.map((_, i) => groupingOf(i))).size).toBe(TOGETHER.length);
});
