import { describe, expect, test } from 'bun:test';
import { around, aDay } from './release';

const days = (n: number, of: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => ({
    bucket: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10),
    visitors: of(i),
  }));

describe('the days around a release', () => {
  test('neither the day itself nor today counts', () => {
    // Day 10 went live (999 people), day 20 is today (1 so far).
    const p = days(21, (i) => (i === 10 ? 999 : i === 20 ? 1 : i < 10 ? 10 : 30));
    expect(around(p, p[10]!.bucket, p[20]!.bucket)).toEqual({ days: 7, before: 10, after: 30 });
  });
  test('whole weeks once there is one, so a weekend stands on both sides', () => {
    const weekend = (i: number) => (i % 7 === 0 || i % 7 === 6 ? 10 : 100);
    const p = days(40, weekend);
    const a = around(p, p[15]!.bucket, '2027-01-01')!;
    expect(a.days).toBe(14);
    expect(a.before).toBeCloseTo(a.after, 6);
  });
  test('a young release has the days it has; one from today has none', () => {
    const p = days(12, (i) => i);
    expect(around(p, p[8]!.bucket, p[11]!.bucket)).toEqual({ days: 2, before: 6.5, after: 9.5 });
    expect(around(p, p[11]!.bucket, p[11]!.bucket)).toBeNull();
    expect(around(p, p[10]!.bucket, p[11]!.bucket)).toBeNull();
  });
  test('days from before the site was counted are no zero', () => {
    const p = days(12, (i) => (i < 5 ? 0 : 20));
    expect(around(p, p[6]!.bucket, '2027-01-01', 5)).toEqual({ days: 1, before: 20, after: 20 });
    expect(around(p, p[5]!.bucket, '2027-01-01', 5)).toBeNull();
    expect(around(p, '2020-01-01', '2027-01-01')).toBeNull();
  });
  test('people a day, short', () => {
    expect([0, 0.5, 8.43, 9, 41.4, 1234, 15000].map(aDay)).toEqual(['0', '0.5', '8.4', '9', '41', '1.2K', '15K']);
  });
});
