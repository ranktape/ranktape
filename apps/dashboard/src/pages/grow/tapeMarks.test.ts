import { describe, expect, test } from 'bun:test';
import { placeTicks, shortPlace, strengthAt, strengthTicks } from '@ranktape/shared/src/tape';
import { reach, rows } from './tapeMarks';

const OF = 126_131_366;

describe('the tape measure of the web', () => {
  test('first is 100, last is 0, and every ten times is the same step', () => {
    expect([strengthAt(1, OF), Math.round(strengthAt(OF, OF))]).toEqual([100, 0]);
    const step = strengthAt(100_000, OF) - strengthAt(1_000_000, OF);
    expect(strengthAt(10, OF) - strengthAt(100, OF)).toBeCloseTo(step, 9);
    // The same numbers the server says (linkmap/book.ts, strengthOf): Product Hunt, and a shop at 243,567.
    expect([strengthAt(776, OF).toFixed(1), strengthAt(243_567, OF).toFixed(1)]).toEqual(['64.3', '33.5']);
  });
  test('shows as much of itself as the ones on it need', () => {
    expect([reach([]), reach([12]), reach([37]), reach([47.9]), reach([80, 3]), reach([99])]).toEqual([
      40, 40, 50, 60, 90, 100,
    ]);
  });
  test('the upper edge has a number at every ten times, inside what is shown', () => {
    const t = placeTicks(OF, 50);
    expect(t.filter((x) => x.label).map((x) => x.label)).toEqual(['10M', '1M', '100k']);
    expect(t.every((x) => x.at > 0 && x.at <= 50)).toBe(true);
    expect(placeTicks(OF, 100, false).map((x) => x.label)).toEqual([
      '10M',
      '1M',
      '100k',
      '10k',
      '1k',
      '100',
      '10',
      '1',
    ]);
    // 100M stands so near the start that its number would lie on the edge.
    expect(placeTicks(OF, 100, false).map((x) => x.label)).not.toContain('100M');
    expect([shortPlace(100_000), shortPlace(1), shortPlace(10_000_000)]).toEqual(['100k', '1', '10M']);
  });
  test('the lower edge counts to the end', () => {
    expect(strengthTicks(40).length).toBe(40);
    expect(
      strengthTicks(40)
        .filter((x) => x.label)
        .map((x) => x.label),
    ).toEqual(['10', '20', '30', '40']);
    expect(strengthTicks(50, 5).map((x) => x.size)).toEqual([1, 2, 1, 2, 1, 2, 1, 2, 1, 2]);
  });
  test('no name lies on another, and none runs off the end', () => {
    const box = (key: string, x: number, right = 100) => ({ key, x, left: 14, right });
    const r = rows([box('a', 100), box('b', 150), box('c', 160), box('d', 400), box('far', 590)], 600);
    expect(['a', 'b', 'c', 'd'].map((k) => r.get(k)!.row)).toEqual([0, 1, 2, 0]);
    expect(r.get('far')!.shift).toBe(-90);
    expect(rows([box('left', 2)], 600).get('left')!.shift).toBe(12);
  });
});
