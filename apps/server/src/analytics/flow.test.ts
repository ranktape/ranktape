import { expect, test } from 'bun:test';
import { flowFrom } from './flow';

// The database sends rows in no set order. The same rows must always make the same picture (the screenshot
// check saw the Sources flow change between two loads of the same data).
test('the same rows in any order give the same flow, equal numbers ordered by name', () => {
  const rows = [
    { source: 'Reddit', page: '/a', outcome: 'Left' as const, visits: 14, revenue: 0 },
    { source: 'WhatsApp', page: '/b', outcome: 'Looked around' as const, visits: 14, revenue: 0 },
    { source: 'Google', page: '/a', outcome: 'Bought' as const, visits: 30, revenue: 900 },
    { source: 'Other', page: '/b', outcome: 'Left' as const, visits: 50, revenue: 0 },
  ];
  const a = flowFrom(rows);
  const b = flowFrom([...rows].reverse());
  expect(b).toEqual(a);
  expect(a.sources.map((s) => s.name)).toEqual(['Google', 'Reddit', 'WhatsApp', 'Other']);
  expect(a.visits).toBe(108);
});
