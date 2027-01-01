import { describe, expect, test } from 'bun:test';
import { mapMonths } from '@ranktape/shared/src/domain';
import { dotsOf, perDot } from './linkDots';

const kinds = (p: Parameters<typeof dotsOf>[0]) => {
  const d = dotsOf(p);
  const n = (k: string) => d.dots.filter((x) => x.kind === k).length;
  return { per: d.per, you: n('you'), both: n('both'), them: n('them') };
};

describe('the disc of dots', () => {
  test('a dot is one site while they fit, then a round number of them', () => {
    expect(perDot(0)).toBe(1);
    expect(perDot(260)).toBe(1);
    expect(perDot(261)).toBe(2);
    expect(perDot(33_396)).toBe(200);
    expect(perDot(424_000)).toBe(2_000);
  });

  test('the numbers of a real small tool, December 2026: you are a few dots in a crowd', () => {
    expect(kinds({ yours: 277, both: 297, theirs: 32_822 })).toEqual({ per: 200, you: 1, both: 1, them: 164 });
  });

  test('few sites are counted one by one, and nobody is rounded away', () => {
    expect(kinds({ yours: 3, both: 0, theirs: 41 })).toEqual({ per: 1, you: 3, both: 0, them: 41 });
    expect(kinds({ yours: 1, both: 1, theirs: 400_000 })).toMatchObject({ you: 1, both: 1 });
    expect(kinds({ yours: 0, both: 0, theirs: 0 })).toEqual({ per: 1, you: 0, both: 0, them: 0 });
  });

  test('every dot is on the disc, you in the middle, and none lies on another', () => {
    const { dots, size } = dotsOf({ yours: 40, both: 20, theirs: 190 });
    expect(Math.max(...dots.map((d) => Math.hypot(d.x, d.y))) + size).toBeLessThanOrEqual(1);
    const far = (k: string) => Math.max(...dots.filter((d) => d.kind === k).map((d) => Math.hypot(d.x, d.y)));
    expect(far('you')).toBeLessThan(far('both'));
    expect(far('both')).toBeLessThan(far('them'));
    let nearest = Infinity;
    for (let i = 0; i < dots.length; i++)
      for (let j = 0; j < i; j++)
        nearest = Math.min(nearest, Math.hypot(dots[i]!.x - dots[j]!.x, dots[i]!.y - dots[j]!.y));
    expect(nearest).toBeGreaterThan(size * 2);
  });

  test("the map's name in words", () => {
    expect(mapMonths('cc-main-2026-oct-nov-dec')).toBe('October to December 2026');
    expect(mapMonths('cc-main-2027-jan')).toBe('January 2027');
  });
});
