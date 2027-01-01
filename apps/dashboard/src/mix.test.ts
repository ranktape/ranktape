import { describe, expect, test } from 'bun:test';
import { toneOf } from './mix';

describe('what a visit came to, against the days before', () => {
  test('more sales are good, fewer are bad, and a handful more is no more than luck', () => {
    expect(toneOf('good', { n: 300, of: 5000 }, { n: 200, of: 5000 })).toEqual({ tone: 'good', sure: true });
    expect(toneOf('good', { n: 200, of: 5000 }, { n: 300, of: 5000 })).toEqual({ tone: 'bad', sure: true });
    expect(toneOf('good', { n: 12, of: 500 }, { n: 10, of: 500 })).toEqual({ tone: 'good', sure: false });
    expect(toneOf('good', { n: 10, of: 500 }, { n: 10, of: 500 }).tone).toBe('same');
  });
  test('twice the people who get stuck on twice the visits is nothing to be red about', () => {
    expect(toneOf('bad', { n: 200, of: 10_000 }, { n: 100, of: 5000 })).toEqual({ tone: 'same', sure: false });
    expect(toneOf('bad', { n: 300, of: 10_000 }, { n: 100, of: 10_000 })).toEqual({ tone: 'bad', sure: true });
    expect(toneOf('bad', { n: 100, of: 10_000 }, { n: 300, of: 10_000 })).toEqual({ tone: 'good', sure: true });
  });
  test('a sign and its colour never say two things: more of them on far more visits is neither', () => {
    expect(toneOf('bad', { n: 120, of: 20_000 }, { n: 100, of: 5000 }).tone).toBe('same');
    expect(toneOf('bad', { n: 90, of: 1000 }, { n: 100, of: 5000 }).tone).toBe('same');
  });
  test('nobody before, or nobody at all', () => {
    expect(toneOf('bad', { n: 5, of: 10 }, { n: 0, of: 0 }).tone).toBe('same');
    expect(toneOf('bad', { n: 0, of: 0 }, { n: 0, of: 0 }).tone).toBe('same');
    expect(toneOf('look', { n: 900, of: 1000 }, { n: 1, of: 1000 }).tone).toBe('same');
  });
});
