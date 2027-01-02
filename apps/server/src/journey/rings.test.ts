import { describe, expect, test } from 'bun:test';
import { resolvePeriod } from '../api/period';
import { MAX_RINGS, monthSpans } from './rings';

const at = (iso: string) => Date.parse(iso);

describe('growth rings: one ring a month, in the site time zone', () => {
  test('from the month of the first visit to today, the first ring starting on its day and the last stopping at today', () => {
    const now = at('2026-12-23T10:00:00Z');
    const s = monthSpans(at('2026-10-17T06:00:00Z'), now, 'Asia/Kolkata');
    expect(s.map((x) => [x.month, x.fromDay, x.toDay, x.days])).toEqual([
      ['2026-10', 17, 31, 31],
      ['2026-11', 1, 30, 30],
      ['2026-12', 1, 23, 31],
    ]);
    // Local midnight in India is 18:30 UTC the day before.
    expect(s[1]!.from.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(s[2]!.to.getTime()).toBe(now);
  });

  test('each ring covers exactly the dates Home shows for that month', () => {
    const now = at('2026-12-23T10:00:00Z');
    for (const tz of ['Asia/Kolkata', 'America/Santiago', 'America/Los_Angeles', 'Asia/Kathmandu', 'UTC']) {
      for (const s of monthSpans(at('2025-09-02T12:00:00Z'), now, tz)) {
        const p = resolvePeriod('custom', tz, new Date(now), { from: s.first, to: s.last });
        expect([tz, s.month, p.key, p.from.getTime(), p.to.getTime()]).toEqual([
          tz,
          s.month,
          'custom',
          s.from.getTime(),
          s.to.getTime(),
        ]);
      }
    }
  });

  test('rings touch and never overlap, across a year end and clock changes', () => {
    const now = at('2026-12-23T10:00:00Z');
    for (const tz of ['America/Santiago', 'Europe/London', 'Australia/Lord_Howe']) {
      const s = monthSpans(at('2025-06-15T12:00:00Z'), now, tz);
      for (let i = 1; i < s.length; i++)
        expect([tz, s[i]!.month, s[i]!.from.getTime()]).toEqual([tz, s[i]!.month, s[i - 1]!.to.getTime()]);
      expect(s.map((x) => x.month)).toContain('2026-01');
    }
  });

  test('the first visit late on the last day in UTC is already next month where the site lives', () => {
    // 31 Oct 20:00 UTC is 1 Nov 01:30 in India: no October ring.
    const s = monthSpans(at('2026-10-31T20:00:00Z'), at('2026-12-23T10:00:00Z'), 'Asia/Kolkata');
    expect(s.map((x) => [x.month, x.fromDay])).toEqual([
      ['2026-11', 1],
      ['2026-12', 1],
    ]);
  });

  test('an old site gets the last two years, every ring whole', () => {
    const s = monthSpans(at('2021-03-05T00:00:00Z'), at('2026-12-23T10:00:00Z'), 'UTC');
    expect(s.length).toBe(MAX_RINGS);
    expect([s[0]!.month, s[0]!.fromDay, s.at(-1)!.month]).toEqual(['2025-01', 1, '2026-12']);
  });

  test('a site whose first visit is today has one ring, from today to today', () => {
    const now = at('2026-12-23T10:00:00Z');
    const s = monthSpans(at('2026-12-23T08:00:00Z'), now, 'UTC');
    expect(s.map((x) => [x.month, x.fromDay, x.toDay])).toEqual([['2026-12', 23, 23]]);
  });
});
