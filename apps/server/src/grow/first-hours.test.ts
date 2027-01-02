import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-first-hours-'));

const { comparable, firstHours, sayFirstHours } = await import('./first-hours');

/** `n` visits in every quarter of an hour of the `days` before the release. */
const steady = (days: number, n: number) =>
  new Map(Array.from({ length: days * 96 }, (_, i) => [-i - 1, n] as [number, number]));

describe('the first hours of a release', () => {
  test('visits are added up from the release, and what was already under way is left out', () => {
    // Quarter -1 is a visit that began before the release: not one of its visits.
    const x = firstHours(
      new Map([
        [-1, 9],
        [0, 2],
        [1, 3],
        [5, 4],
      ]),
      steady(28, 1),
      90,
    );
    expect(x.visits).toBe(9);
    expect(x.line.map((p) => [p[0], p[1]])).toEqual([
      [0, 0],
      [15, 2],
      [30, 5],
      [45, 5],
      [60, 5],
      [75, 5],
      [90, 9],
    ]);
    // One visit a quarter, six quarters: six is usual.
    expect(x.usual).toEqual({ low: 6, high: 6, days: 28 });
    expect(x.word).toBe('high');
    expect(x.line.at(-1)).toEqual([90, 9, 6, 6]);
  });

  test('ten minutes are compared with ten minutes, not with a whole quarter', () => {
    const x = firstHours(new Map([[0, 2]]), steady(28, 3), 10);
    expect(x.usual).toEqual({ low: 2, high: 2, days: 28 });
    expect(x.word).toBe('usual');
  });

  test('the same hours of other days, so a quiet night is judged by quiet nights', () => {
    // Every day: 10 visits a quarter in the first hour after this clock time, none in the others.
    const past = new Map<number, number>();
    for (let d = 1; d <= 28; d++) for (let q = 0; q < 4; q++) past.set(-d * 96 + q, 10);
    expect(
      firstHours(
        new Map([
          [0, 10],
          [1, 10],
          [2, 10],
          [3, 10],
        ]),
        past,
        60,
      ).word,
    ).toBe('usual');
    expect(firstHours(new Map([[0, 10]]), past, 60).word).toBe('low');
  });

  test('a day that reaches past the release, or before the first visit, is not compared', () => {
    expect(comparable(steady(28, 1), 60)).toHaveLength(28);
    // 30 hours after: yesterday's 30 hours would run into the release itself.
    expect(comparable(steady(28, 1), 30 * 60)[0]).toBe(2);
    expect(comparable(steady(9, 1), 60)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(comparable(new Map(), 60)).toEqual([]);
  });

  test('a new site is told so, and gets no band and no word it did not earn', () => {
    const x = firstHours(new Map([[0, 5]]), steady(9, 1), 60);
    expect(x.usual).toBeNull();
    expect(x.word).toBe('new');
    expect(x.line.at(-1)).toEqual([60, 5, null, null]);
    expect(sayFirstHours({ ...x, minutes: 60 })).toBe(
      '5 visits in the first hour. The site is too new to say what is usual.',
    );
  });

  test('the sentence, for one visit, a range and two days', () => {
    expect(sayFirstHours({ visits: 1, usual: { low: 0, high: 3, days: 28 }, word: 'usual', minutes: 40 })).toBe(
      '1 visit in the first 40 minutes. These hours usually bring 0 to 3.',
    );
    expect(sayFirstHours({ visits: 1284, usual: { low: 400, high: 400, days: 20 }, word: 'high', minutes: 2880 })).toBe(
      '1,284 visits in the first 2 days. These hours usually bring 400.',
    );
  });

  test('the line never has more points than a small card can draw', () => {
    expect(firstHours(new Map(), steady(28, 1), 12 * 60).line.length).toBe(49);
    expect(firstHours(new Map(), steady(28, 1), 48 * 60).line.length).toBe(49);
  });
});
