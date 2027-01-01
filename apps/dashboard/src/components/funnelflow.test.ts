import { describe, expect, test } from 'bun:test';
import { flowLine } from './FunnelFlow';

describe('the shape of a funnel', () => {
  test('full height at the start, flat, then down to the next step', () => {
    expect(flowLine([100, 50], 200)).toBe('M0 0 H52 C76 0 76 100 100 100 H200');
  });
  test('a step nobody reached still shows as a hair, never outside the picture', () => {
    expect(flowLine([100, 0], 200)).toContain(' 197 H200');
    expect(flowLine([140], 200)).toBe('M0 0 H100');
  });
  test('no steps draws nothing that breaks', () => {
    expect(flowLine([], 200)).not.toContain('NaN');
  });
});
