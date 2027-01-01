import { describe, expect, test } from 'bun:test';
import { climbOf, stepOf } from './standing';

const w = { from: '2026-11-21', to: '2026-12-20' };
const search = (q: string, place: number, shown = 100, clicks = 1) => ({ q, place, shown, clicks, page: '/' });

describe('the climb to first place', () => {
  test('a place is an average: 10.4 is still page one, 10.6 is not', () => {
    expect([1, 1.4, 1.5, 3.4, 3.6, 10.4, 10.6, 20.4, 20.6, 87].map(stepOf)).toEqual([
      'first',
      'first',
      'three',
      'three',
      'one',
      'one',
      'two',
      'two',
      'back',
      'back',
    ]);
  });

  test('counts every search on its step, now and before, and says where each one was', () => {
    const c = climbOf(
      w,
      [search('a', 1), search('b', 7.26, 900, 30), search('c', 14)],
      [search('a', 4), search('b', 12.34), search('gone', 2)],
    )!;
    expect([c.steps.first, c.steps.three, c.steps.one, c.steps.two]).toEqual([
      { now: 1, before: 0 },
      { now: 0, before: 1 },
      { now: 1, before: 1 },
      { now: 1, before: 1 },
    ]);
    expect([c.total, c.totalBefore]).toEqual([3, 3]);
    expect(c.dots.map((d) => [d.q, d.place, d.was])).toEqual([
      ['b', 7.3, 12.3],
      ['a', 1, 4],
      ['c', 14, null],
    ]);
  });

  test('the next step is the search on page two that is shown most; with none there, the best one on page one', () => {
    expect(
      climbOf(w, [search('close', 12, 50), search('closer', 11, 40), search('three', 5, 9000)], [])!.next,
    ).toMatchObject({ q: 'close', into: 'one' });
    expect(climbOf(w, [search('three', 5, 9000), search('first', 1)], [])!.next).toMatchObject({
      q: 'three',
      into: 'three',
    });
    expect(climbOf(w, [search('first', 1)], [])!.next).toBeNull();
  });

  test('a search seen once or twice has no place worth drawing, and no searches means no picture', () => {
    expect(climbOf(w, [search('once', 1, 1)], [])).toBeNull();
    expect(climbOf(w, [], [])).toBeNull();
    expect(climbOf(w, [search('a', 3), search('luck', 1, 4)], [])!.total).toBe(1);
  });
});
