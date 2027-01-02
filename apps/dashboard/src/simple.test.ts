import { describe, expect, test } from 'bun:test';
import { inSimple, narrowed } from './inSimple';
import type { Route, View } from './router';

describe('what Simple shows', () => {
  test('a few screens, and always the one somebody stands on', () => {
    const all: View[] = [
      'overview',
      'live',
      'revenue',
      'links',
      'visitors',
      'funnels',
      'journeys',
      'seo',
      'grow',
      'ai',
      'settings',
    ];
    expect(all.filter((v) => inSimple(v, 'overview'))).toEqual(['overview', 'live', 'visitors', 'grow', 'settings']);
    // A link to Money, or the search, opens it all the same.
    expect(inSimple('revenue', 'revenue')).toBe(true);
  });
  test('a dashboard that is narrowed to something says so', () => {
    expect([narrowed({ filters: {} } as Route), narrowed({ filters: { country: 'IN' } } as unknown as Route)]).toEqual([
      false,
      true,
    ]);
  });
});
