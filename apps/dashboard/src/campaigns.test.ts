import { describe, expect, test } from 'bun:test';
import { BRICK_STEPS, brickShade, trackScale } from './campaigns';

describe('the campaign bar', () => {
  test('the first block is the full colour, each next one lighter, and a seventh never invents a colour', () => {
    expect(brickShade(0)).toBe('var(--d1)');
    expect(brickShade(1)).toBe('color-mix(in oklab, var(--d1) 76%, var(--surface))');
    expect(brickShade(9)).toBe(brickShade(5));
    expect([...BRICK_STEPS].every((s, i, a) => i === 0 || s < a[i - 1]!)).toBe(true);
  });

  test('the bar stands for the target, or for the result or pace once past it', () => {
    expect(trackScale(500, 120, 300)).toBe(500);
    expect(trackScale(500, 620, null)).toBe(620);
    expect(trackScale(500, 300, 900)).toBe(900);
    expect(trackScale(0, 0, null)).toBe(1);
  });
});
