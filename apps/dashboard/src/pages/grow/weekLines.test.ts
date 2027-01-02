import { describe, expect, test } from 'bun:test';
import { between, bubbleRows, dayMonth, dayNo, mondayOf, needle, SHEET, sheets, weekDays } from './weekLines';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const day = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

describe('the week in words', () => {
  test('a week starts on its Monday, over New Year too', () => {
    expect(day(mondayOf('2026-W52'))).toBe('2026-12-21');
    expect(day(mondayOf('2026-W53'))).toBe('2026-12-28');
    expect(day(mondayOf('2027-W01'))).toBe('2027-01-04');
    expect(day(mondayOf('2025-W01'))).toBe('2024-12-30');
    expect([weekDays('2026-W52'), weekDays('2026-W53'), weekDays('nonsense')]).toEqual([
      '21–27 December',
      '28 December – 3 January',
      '',
    ]);
  });

  test('when an update ran, in as few words as it takes', () => {
    expect(between('2026-12-02', '2026-12-18', NOW)).toBe('2–18 Dec');
    expect(between('2026-11-28', '2026-12-03', NOW)).toBe('28 Nov – 3 Dec');
    expect(between('2026-12-24', null, NOW)).toBe('since 24 Dec');
    expect(between('2026-06-24', '2026-06-24', NOW)).toBe('24 Jun');
    expect(dayMonth('2025-12-31', NOW)).toBe('31 Dec 2025');
  });
});

describe("Google's line", () => {
  const from = dayNo('2026-10-01');
  const to = dayNo('2026-12-24');
  const points = (d: string) =>
    [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  /** Where on the line it leaves the middle. */
  const moves = (d: string) =>
    points(d)
      .filter(([, y]) => y !== 20)
      .map(([x]) => x);

  test('it is flat while Google is quiet', () => {
    expect(needle([], from, to, 168, 20, 9)).toBe('M0,20L168,20');
  });

  test('it shakes only on the days an update ran, and a core one swings wider', () => {
    const core = { name: 'December 2026 core update', start: '2026-12-02', end: '2026-12-18' };
    const spam = { name: 'October 2026 spam update', start: '2026-10-10', end: '2026-10-14' };
    const x = (d: string) => ((dayNo(d) - from) / (to - from)) * 168;
    const d = needle([core], from, to, 168, 20, 9);
    expect(Math.min(...moves(d))).toBeGreaterThanOrEqual(x('2026-12-02'));
    expect(Math.max(...moves(d))).toBeLessThanOrEqual(x('2026-12-19'));
    const wide = (s: string) => Math.max(...points(s).map(([, y]) => Math.abs(y - 20)));
    expect(wide(d)).toBeGreaterThan(wide(needle([spam], from, to, 168, 20, 9)));
    expect(wide(d)).toBeLessThanOrEqual(9);
  });

  test('an update that still runs shakes to the end; one from before the picture is left out', () => {
    const running = needle(
      [{ name: 'January 2027 core update', start: '2026-12-20', end: null }],
      from,
      to,
      168,
      20,
      9,
    );
    expect(Math.max(...moves(running))).toBeGreaterThan(160);
    expect(
      needle([{ name: 'August 2026 spam update', start: '2026-08-20', end: '2026-08-28' }], from, to, 168, 20, 9),
    ).toBe('M0,20L168,20');
    // One day long: a hair on twelve weeks, and still seen.
    expect(
      moves(needle([{ name: 'spam', start: '2026-11-10', end: '2026-11-10' }], from, to, 168, 20, 9)).length,
    ).toBeGreaterThan(1);
  });
});

describe('AI answers as bubbles', () => {
  test('one for each answer while they are few, and ten for all of them after that', () => {
    expect(
      bubbleRows([
        { asked: 7, n: 3 },
        { asked: 7, n: 0 },
        { asked: 2, n: 2 },
      ]),
    ).toEqual([
      { cells: 7, you: 3 },
      { cells: 7, you: 0 },
      { cells: 2, you: 2 },
    ]);
    expect(
      bubbleRows([
        { asked: 280, n: 140 },
        { asked: 3, n: 1 },
      ]),
    ).toEqual([
      { cells: 10, you: 5 },
      { cells: 3, you: 1 },
    ]);
  });
  test('named once is seen, and one missing is seen too', () => {
    expect(
      bubbleRows([
        { asked: 280, n: 1 },
        { asked: 280, n: 279 },
        { asked: 280, n: 280 },
        { asked: 1, n: 0 },
      ]),
    ).toEqual([
      { cells: 10, you: 1 },
      { cells: 10, you: 9 },
      { cells: 10, you: 10 },
      { cells: 1, you: 0 },
    ]);
  });
});

describe("a site's pages as sheets", () => {
  test('every page is drawn or counted, and none lies outside', () => {
    for (const w of [240, 312, 500])
      for (const h of [64, 190])
        for (const [read, piles] of [
          [0, []],
          [1, []],
          [11, []],
          [12, []],
          [30, []],
          [400, []],
          [30, [10]],
          [30, [3, 4, 5]],
          [90, [80]],
          [60, [20, 20, 20]],
        ] as Array<[number, number[]]>) {
          const s = sheets(read, piles, w, h);
          const shown = s.sheets.filter((x) => x.pile === null).length + s.piles.reduce((a, l) => a + l.n, 0);
          expect({ w, h, read, piles, all: shown + s.left }).toEqual({ w, h, read, piles, all: read });
          for (const x of s.sheets)
            expect(x.x >= 0 && (x.x + SHEET.w) * s.k <= w + 0.5 && x.y + SHEET.h <= s.h + 0.01).toBe(true);
          if (!s.left && !piles.length) expect(s.h * s.k).toBeLessThanOrEqual(h + 0.5);
        }
  });
  test('as big as they can be, and never one alone on its line', () => {
    const lines = (n: number, h = 190) => {
      const by = new Map<number, number>();
      for (const s of sheets(n, [], 500, h).sheets) by.set(s.y, (by.get(s.y) ?? 0) + 1);
      return [...by.values()];
    };
    expect([lines(7), lines(11), lines(12), lines(12, 64)]).toEqual([[7], [6, 5], [6, 6], [12]]);
    for (let n = 2; n <= 40; n++)
      expect({ n, alone: lines(n).length > 1 && lines(n).at(-1) === 1 }).toEqual({ n, alone: false });
    expect(sheets(3, [], 500, 190).k).toBeGreaterThan(sheets(30, [], 500, 190).k);
  });
  test('copies lie on their pile, pages of their own never touch', () => {
    const s = sheets(14, [4], 500, 190);
    const pile = s.sheets.filter((x) => x.pile === 0);
    expect(pile.map((x) => x.x)).toEqual([0, 14, 28, 42]);
    const own = s.sheets.filter((x) => x.pile === null);
    for (const [i, a] of own.entries())
      for (const b of own.slice(i + 1)) expect(a.y !== b.y || Math.abs(a.x - b.x) >= SHEET.w).toBe(true);
    expect(s.piles).toEqual([{ x: 0, y: 0, n: 4 }]);
  });
});
