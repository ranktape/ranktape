import { describe, expect, test } from 'bun:test';
import { chartStart, everyDay, inFirstMonth, newerThan, shownDays } from './newsite';

const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 25 + i)).toISOString().slice(0, 10));
const at = (iso: string) => Date.parse(iso);

describe('where a new site’s chart starts', () => {
  test('the day before the first visit, not weeks of zeros', () => {
    const i = chartStart(days, at('2026-12-10T09:00:00Z'), 'UTC');
    expect(days[i]).toBe('2026-12-09');
  });
  test('at least a week, so one good day never fills the whole width', () => {
    const i = chartStart(days, at('2026-12-23T09:00:00Z'), 'UTC');
    expect(days.length - i).toBe(7);
    expect(days[i]).toBe('2026-12-18');
  });
  test('a site older than the dates, one with no visit yet, and one still loading: the dates as asked for', () => {
    expect(chartStart(days, at('2026-03-01T00:00:00Z'), 'UTC')).toBe(0);
    expect(chartStart(days, at('2026-11-25T10:00:00Z'), 'UTC')).toBe(0);
    expect(chartStart(days, null, 'UTC')).toBe(0);
    expect(chartStart(days, undefined, 'UTC')).toBe(0);
  });
  test('dates that all end before the first visit are left alone', () => {
    expect(chartStart(days, at('2027-02-01T00:00:00Z'), 'UTC')).toBe(0);
  });
  test('the first day is a day in the site’s own time zone', () => {
    // 20:00 UTC on the 9th is already the 10th in India.
    expect(days[chartStart(days, at('2026-12-09T20:00:00Z'), 'Asia/Kolkata')]).toBe('2026-12-09');
    expect(days[chartStart(days, at('2026-12-09T20:00:00Z'), 'UTC')]).toBe('2026-12-08');
  });
  test('fewer days than a week are all kept', () => {
    expect(chartStart(days.slice(0, 3), at('2026-11-27T10:00:00Z'), 'UTC')).toBe(0);
  });
});

test('a day with nothing is a day at zero, not a day left out', () => {
  const none = (day: string) => ({ day, n: 0 });
  const got = everyDay(['2026-12-01', '2026-12-02', '2026-12-03'], [{ day: '2026-12-03', n: 4 }], none);
  expect(got).toEqual([
    { day: '2026-12-01', n: 0 },
    { day: '2026-12-02', n: 0 },
    { day: '2026-12-03', n: 4 },
  ]);
  // Nothing counted is ever dropped, even on a day nobody asked for.
  expect(everyDay(['2026-12-02'], [{ day: '2026-12-01', n: 2 }], none).map((d) => d.n)).toEqual([2, 0]);
});

test('new, and in its first month', () => {
  const now = at('2026-12-24T02:00:00Z');
  expect(newerThan(at('2026-12-20T00:00:00Z'), 35, now)).toBe(true);
  expect(newerThan(at('2026-11-01T00:00:00Z'), 35, now)).toBe(false);
  expect(newerThan(null, 35, now)).toBe(false);
  expect(inFirstMonth(at('2026-12-01T10:00:00Z'), 'UTC', now)).toBe(true);
  expect(inFirstMonth(at('2026-11-30T10:00:00Z'), 'UTC', now)).toBe(false);
  // 20:00 UTC on 30 November is already December in India.
  expect(inFirstMonth(at('2026-11-30T20:00:00Z'), 'Asia/Kolkata', now)).toBe(true);
  expect(inFirstMonth(undefined, 'UTC', now)).toBe(false);
});

describe('the days a small chart shows', () => {
  test('every day from the first one on, quiet ones too', () => {
    const got = shownDays(days, ['2026-12-20', '2026-12-20', '2026-12-23'], at('2026-12-10T09:00:00Z'), 'UTC');
    expect(got[0]).toBe('2026-12-09');
    expect(got.at(-1)).toBe('2026-12-24');
    expect(got.length).toBe(16);
  });
  test('an AI that read the site before anyone visited is never cut off', () => {
    expect(shownDays(days, ['2026-12-01'], at('2026-12-20T09:00:00Z'), 'UTC')[0]).toBe('2026-12-01');
  });
  test('an older answer without the days still draws the days it has', () => {
    expect(shownDays(undefined, ['2026-12-03', '2026-12-01'], null, 'UTC')).toEqual(['2026-12-01', '2026-12-03']);
  });
});
