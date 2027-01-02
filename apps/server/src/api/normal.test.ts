import { describe, expect, test } from 'bun:test';
import { NORMAL_PAST } from '@ranktape/shared';
import { comparable, likeOf, startDays } from './normal';
import { localNow, resolvePeriod, shiftLocalDays } from './period';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date(Date.UTC(2026, 11, 22, 20, 0, 0));

describe('what a period is compared with', () => {
  test('a single day is compared with the same weekday, in the site’s own time zone', () => {
    expect(likeOf(resolvePeriod('today', 'America/Los_Angeles', NOW))).toEqual({ like: 'day', weekday: 2 });
    expect(likeOf(resolvePeriod('today', 'Asia/Kolkata', NOW))).toEqual({ like: 'day', weekday: 3 });
    expect(likeOf(resolvePeriod('yesterday', 'Asia/Kolkata', NOW))).toEqual({ like: 'day', weekday: 2 });
    expect(likeOf(resolvePeriod('custom', 'UTC', NOW, { from: '2026-12-13', to: '2026-12-13' }))).toEqual({
      like: 'day',
      weekday: 0,
    });
  });

  test('24 hours, 7 days and a few picked days are compared with the same span of past weeks', () => {
    expect(likeOf(resolvePeriod('24h', 'UTC', NOW)).like).toBe('24h');
    expect(likeOf(resolvePeriod('7d', 'UTC', NOW)).like).toBe('week');
    expect(likeOf(resolvePeriod('custom', 'UTC', NOW, { from: '2026-12-01', to: '2026-12-07' })).like).toBe('week');
    expect(likeOf(resolvePeriod('custom', 'UTC', NOW, { from: '2026-12-01', to: '2026-12-03' })).like).toBe('days');
  });

  test('longer than a week: nothing comparable (no strip), and no periods to read', () => {
    for (const key of ['30d', '90d', '12m', 'month', 'lastmonth'] as const) {
      const p = resolvePeriod(key, 'UTC', NOW);
      if (p.to.getTime() - p.from.getTime() > 7 * DAY + HOUR) {
        expect(likeOf(p)).toEqual({ like: null, weekday: null });
        expect(comparable(p, 0)).toEqual([]);
      }
    }
    expect(likeOf(resolvePeriod('custom', 'UTC', NOW, { from: '2026-12-01', to: '2026-12-08' })).like).toBeNull();
  });
});

describe('the comparable periods', () => {
  test('today so far: 28 past Wednesdays in India, each from its midnight to the same clock time', () => {
    const tz = 'Asia/Kolkata';
    const p = resolvePeriod('today', tz, NOW);
    const spans = comparable(p, 0);
    expect(spans.length).toBe(NORMAL_PAST);
    for (const s of spans) {
      const a = localNow(s.from, tz);
      expect(a.weekday).toBe(3);
      expect([a.h, s.from.getUTCMinutes() % 30]).toEqual([0, 0]);
      // Up to 01:30 local, like now.
      expect(s.to.getTime() - s.from.getTime()).toBe(1.5 * HOUR);
    }
    // Oldest first, a week apart, the last one the Wednesday before today.
    expect(startDays(spans, tz).slice(-2)).toEqual(['2026-12-09', '2026-12-16']);
    expect(startDays(spans, tz)[0]).toBe('2026-06-10');
  });

  test('the same moment in Los Angeles is a Tuesday, compared with Tuesdays up to noon', () => {
    const tz = 'America/Los_Angeles';
    const spans = comparable(resolvePeriod('today', tz, NOW), 0);
    expect(spans.every((s) => localNow(s.from, tz).weekday === 2 && localNow(s.to, tz).h === 12)).toBe(true);
    expect(startDays(spans, tz).at(-1)).toBe('2026-12-15');
  });

  test('across a clock change a Tuesday stays midnight to midnight, local time', () => {
    const tz = 'America/New_York';
    const p = resolvePeriod('custom', tz, new Date(Date.UTC(2026, 10, 10)), { from: '2026-11-03', to: '2026-11-03' });
    expect(likeOf(p)).toEqual({ like: 'day', weekday: 2 });
    const last = comparable(p, 0).at(-1)!;
    expect(localNow(last.from, tz)).toMatchObject({ y: 2026, m: 10, d: 27, h: 0, weekday: 2 });
    expect(last.to.getTime() - last.from.getTime()).toBe(DAY);
    expect(p.from.getTime() - last.from.getTime()).toBe(7 * DAY + HOUR);
    // The 25-hour Sunday itself is compared with ordinary 24-hour Sundays.
    const sunday = resolvePeriod('custom', tz, new Date(Date.UTC(2026, 10, 10)), {
      from: '2026-11-01',
      to: '2026-11-01',
    });
    expect(sunday.to.getTime() - sunday.from.getTime()).toBe(25 * HOUR);
    expect(comparable(sunday, 0).every((s) => s.to.getTime() - s.from.getTime() === DAY)).toBe(true);
  });

  test('a day whose clocks jump at midnight (Santiago, 5 Sep 2027) is compared with whole past days', () => {
    const tz = 'America/Santiago';
    const p = resolvePeriod('custom', tz, new Date(Date.UTC(2027, 8, 20)), { from: '2027-09-05', to: '2027-09-05' });
    expect(likeOf(p)).toEqual({ like: 'day', weekday: 0 });
    const last = comparable(p, 0).at(-1)!;
    expect(localNow(last.from, tz)).toMatchObject({ y: 2027, m: 8, d: 29, h: 0 });
    expect(last.to.getTime() - last.from.getTime()).toBe(DAY);
  });

  test('a week against past weeks: none of them overlap each other or this one', () => {
    const p = resolvePeriod('7d', 'Asia/Kolkata', NOW);
    const spans = [...comparable(p, 0), { from: p.from, to: p.to }];
    for (let i = 1; i < spans.length; i++)
      expect(spans[i]!.from.getTime()).toBeGreaterThanOrEqual(spans[i - 1]!.to.getTime());
    // A picked 7 days touch their neighbours exactly.
    const picked = resolvePeriod('custom', 'UTC', NOW, { from: '2026-12-01', to: '2026-12-07' });
    const before = comparable(picked, 0).at(-1)!;
    expect(before.to.getTime()).toBe(picked.from.getTime());
  });

  test('only periods after the site’s first visit count: days before it are not quiet days', () => {
    const tz = 'Asia/Kolkata';
    const p = resolvePeriod('yesterday', tz, NOW);
    // First visit at 09:00 on the Tuesday ten weeks before: that Tuesday started before it, so nine Tuesdays
    // count.
    const tenWeeks = shiftLocalDays(p.from, -70, tz);
    expect(comparable(p, tenWeeks.getTime() + 9 * HOUR).length).toBe(9);
    expect(comparable(p, tenWeeks.getTime()).length).toBe(10);
    expect(comparable(p, NOW.getTime()).length).toBe(0);
  });
});

describe('a week earlier, by the clock on the wall', () => {
  test('keeps the local time and the milliseconds', () => {
    const t = new Date(Date.UTC(2026, 11, 22, 8, 35, 12, 345));
    expect(shiftLocalDays(t, -7, 'Asia/Kolkata').toISOString()).toBe('2026-12-15T08:35:12.345Z');
    // Before the clocks went forward in Berlin, the same 10:35 local was an hour later in UTC.
    const spring = new Date(Date.UTC(2026, 3, 2, 8, 35));
    expect(shiftLocalDays(spring, -7, 'Europe/Berlin').toISOString()).toBe('2026-03-26T09:35:00.000Z');
  });
});
