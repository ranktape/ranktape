import { describe, expect, test } from 'bun:test';
import { bucketKeys, localNow, resolvePeriod } from './period';

describe('the date writer', () => {
  test('is made once per time zone, however many dates are asked for', () => {
    const Real = Intl.DateTimeFormat;
    let made = 0;
    Intl.DateTimeFormat = new Proxy(Real, { construct: (t, args) => (made++, Reflect.construct(t, args)) });
    try {
      for (let i = 0; i < 500; i++)
        for (const tz of ['Pacific/Auckland', 'America/Bogota']) localNow(new Date(1.76e12 + i * 3_600_000), tz);
      bucketKeys(resolvePeriod('12m', 'America/Bogota', new Date(1.76e12)));
    } finally {
      Intl.DateTimeFormat = Real;
    }
    expect(made).toBe(2);
  });
  test('still refuses a time zone that does not exist, every time', () => {
    for (let i = 0; i < 2; i++) expect(() => localNow(new Date(), 'Mars/Base')).toThrow();
  });
});

/** What a period is compared with: the same weekdays and the same hours, whole weeks (or months) earlier. */
describe('what a period is compared with', () => {
  const now = new Date('2027-01-01T04:30:00Z');
  const at = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16);
  const against = (key: string, when = now, range = {}) => {
    const p = resolvePeriod(key, 'Asia/Kolkata', when, range);
    return [at(p.from), at(p.to), at(p.prevFrom), at(p.prevTo)];
  };
  test('today is held against yesterday up to this hour', () => {
    expect(against('today')).toEqual(['2027-01-01T00:00', '2027-01-01T10:00', '2026-12-31T00:00', '2026-12-31T10:00']);
  });
  test('a week against the same seven days a week earlier, the last one up to this hour', () => {
    expect(against('7d')).toEqual(['2026-12-26T00:00', '2027-01-01T10:00', '2026-12-19T00:00', '2026-12-25T10:00']);
  });
  test('30 days against the same weekdays four weeks earlier, 90 against 13 weeks, a year against 52', () => {
    expect(against('30d')).toEqual(['2026-12-03T00:00', '2027-01-01T10:00', '2026-11-05T00:00', '2026-12-04T10:00']);
    expect(against('90d')).toEqual(['2026-10-04T00:00', '2027-01-01T10:00', '2026-07-05T00:00', '2026-10-02T10:00']);
    expect(against('12m')).toEqual(['2026-01-02T00:00', '2027-01-01T10:00', '2025-01-03T00:00', '2026-01-02T10:00']);
  });
  test('one day against the day before it', () => {
    expect(against('yesterday').slice(2)).toEqual(['2026-12-30T00:00', '2026-12-31T00:00']);
    expect(against('24h').slice(2)).toEqual(['2026-12-30T10:00', '2026-12-31T10:00']);
  });
  test('days somebody picked, against the same weekdays before', () => {
    expect(against('custom', now, { from: '2026-12-10', to: '2026-12-12' }).slice(2)).toEqual([
      '2026-12-03T00:00',
      '2026-12-06T00:00',
    ]);
    expect(against('custom', now, { from: '2026-12-10', to: '2026-12-10' }).slice(2)).toEqual([
      '2026-12-03T00:00',
      '2026-12-04T00:00',
    ]);
    expect(against('custom', now, { from: '2026-12-01', to: '2026-12-10' }).slice(2)).toEqual([
      '2026-11-17T00:00',
      '2026-11-27T00:00',
    ]);
  });
  test('a weekday is never held against another one', () => {
    const weekday = (d: Date) =>
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(d);
    for (let n = 1; n <= 400; n += 3) {
      const from = new Date(Date.UTC(2026, 10, 30) - n * 86_400_000).toISOString().slice(0, 10);
      const p = resolvePeriod('custom', 'America/New_York', new Date('2026-12-20T15:00:00Z'), {
        from,
        to: '2026-11-29',
      });
      expect([weekday(p.prevFrom), weekday(p.prevTo)]).toEqual([weekday(p.from), weekday(p.to)]);
    }
  });
  test('this month against the same days of last month, and last month against the one before it', () => {
    expect(against('month', new Date('2026-12-10T04:30:00Z')).slice(2)).toEqual([
      '2026-11-01T00:00',
      '2026-11-10T10:00',
    ]);
    // February has no 31st: then it is held against the whole of it.
    expect(against('month', new Date('2026-03-31T04:30:00Z')).slice(2)).toEqual([
      '2026-02-01T00:00',
      '2026-03-01T00:00',
    ]);
    expect(against('lastmonth').slice(2)).toEqual(['2026-11-01T00:00', '2026-12-01T00:00']);
  });
  test('across a clock change the days stay days', () => {
    const p = resolvePeriod('7d', 'Europe/Berlin', new Date('2026-10-28T09:00:00Z'));
    expect([p.prevFrom, p.prevTo].map((d) => d.toISOString())).toEqual([
      '2026-10-14T22:00:00.000Z',
      '2026-10-21T08:00:00.000Z',
    ]);
  });
  test('the two share two days of 30 and a day of a year, and nothing else', () => {
    const both: Record<string, number> = { '30d': 2, '12m': 1 };
    for (const key of ['today', 'yesterday', '24h', '7d', '30d', '90d', '12m', 'month', 'lastmonth'])
      for (let i = 0; i < 400; i += 7) {
        const p = resolvePeriod(key, 'America/New_York', new Date(Date.UTC(2026, 0, 1 + i, (i * 5) % 24, 17)));
        // An hour more where the clocks changed in them.
        expect(p.prevTo.getTime() - p.from.getTime()).toBeLessThanOrEqual(
          (both[key] ?? 0) * 86_400_000 + (both[key] ? 3_600_000 : 0),
        );
        expect(p.prevFrom.getTime()).toBeLessThan(p.prevTo.getTime());
      }
  });
});
