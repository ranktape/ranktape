import { describe, expect, test } from 'bun:test';
import { normalSentence, normalWords, stripLayout, stripsFit } from './normal';

describe('which periods get a strip', () => {
  test('a day, 24 hours and a week do; a month does not', () => {
    for (const p of ['today', 'yesterday', '24h', '7d']) expect(stripsFit(p)).toBe(true);
    for (const p of ['30d', '90d', '12m', 'month', 'lastmonth']) expect(stripsFit(p)).toBe(false);
  });
  test('picked days: up to seven', () => {
    expect(stripsFit('custom', '2026-12-08', '2026-12-08')).toBe(true);
    expect(stripsFit('custom', '2026-12-01', '2026-12-07')).toBe(true);
    expect(stripsFit('custom', '2026-12-01', '2026-12-08')).toBe(false);
    expect(stripsFit('custom', '2026-12-08', '2026-12-01')).toBe(false);
    expect(stripsFit('custom', '2026-12-08')).toBe(false);
  });
});

describe('where each dot sits', () => {
  test('from the smallest to the biggest of everything drawn', () => {
    const g = stripLayout([10, 20, 30], 40, 12, 28);
    expect(g.dots).toEqual([0, 1 / 3, 2 / 3]);
    expect(g.now).toBe(1);
    expect(g.band![0]).toBeCloseTo(2 / 30, 10);
    expect(g.band![1]).toBeCloseTo(18 / 30, 10);
  });
  test('the dots arrive smallest first', () => {
    expect(stripLayout([30, 10, 20, 10], null, null, null).order).toEqual([3, 0, 2, 1]);
  });
  test('too new: no band; nothing yet: no today; all the same: the middle', () => {
    expect(stripLayout([1, 2], 3, null, null).band).toBeNull();
    expect(stripLayout([1, 2], null, null, null).now).toBeNull();
    expect(stripLayout([0, 0, 0], 0, 0, 0)).toEqual({
      dots: [0.5, 0.5, 0.5],
      order: [0, 1, 2],
      now: 0.5,
      band: [0.5, 0.5],
    });
    expect(stripLayout([], null, null, null).dots).toEqual([]);
  });
});

describe('the words', () => {
  test('high for a Tuesday, or just high where there is no room', () => {
    expect(normalWords('high', 'day', 2)).toEqual({ short: 'high', long: 'high for a Tuesday' });
    expect(normalWords('low', 'week', null)).toEqual({ short: 'low', long: 'low for a week' });
    expect(normalWords('high', '24h', null)!.long).toBe('high for a day');
    expect(normalWords('usual', 'day', 2)).toEqual({ short: 'usual', long: 'usual' });
    // Said once, in the tip, and not under six numbers in a row.
    expect(normalWords('new', 'day', 2)).toBeNull();
    expect(normalWords('none', 'day', 2)).toBeNull();
  });
  test('the sentence says what it was compared with', () => {
    const f = (v: number) => String(Math.round(v));
    expect(normalSentence({ word: 'high', below: 27, above: 0, past: 28, low: 31, high: 58 }, 'day', 2, f, true)).toBe(
      'Higher than 27 of the last 28 Tuesdays at this time. Usual: 31 to 58.',
    );
    expect(
      normalSentence({ word: 'usual', below: 10, above: 18, past: 28, low: 31, high: 58 }, 'week', null, f, false),
    ).toBe('Usual for the last 28 weeks: 31 to 58.');
    expect(normalSentence({ word: 'new', below: 3, above: 5, past: 9, low: null, high: null }, 'day', 3, f, true)).toBe(
      'Too new to tell: 9 past Wednesdays so far, 14 needed.',
    );
    expect(normalSentence({ word: 'new', below: 0, above: 0, past: 0, low: null, high: null }, 'day', 3, f, true)).toBe(
      'Too new to tell: nothing to compare with yet.',
    );
  });
});
