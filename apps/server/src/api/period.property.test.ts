import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { bucketKeys, dayCount, localDateKey, localMidnight, resolvePeriod, startOfLocalDay } from './period';

/**
 * A visit belongs to the day it happened on in the site's own time zone, whatever the zone and on the days
 * the clocks change. Zones picked for their traps: half and quarter hours (India, Nepal, Chatham,
 * Newfoundland), half-hour daylight saving (Lord Howe), clocks that change at midnight (Santiago, Havana,
 * Asunción, Beirut), a whole day skipped (Apia, 2011), and the far edges of the date line (Kiritimati +14,
 * Pago Pago -11).
 */
const ZONES = [
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Pacific/Chatham',
  'America/St_Johns',
  'Australia/Lord_Howe',
  'America/Santiago',
  'America/Havana',
  'America/Asuncion',
  'Asia/Beirut',
  'Pacific/Apia',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'Africa/Casablanca',
  'Asia/Tehran',
];
const DAY = 86_400_000;
/**
 * Samoa went from 29 to 31 December 2011: the 30th never was. Random dates land in that week about once in 25
 * runs, so the moments around it are tried every time: the first of the 31st, later that day, the last day
 * the lost one is still among the 7 dates, and the day after.
 */
const LOST = '2011-12-30';
const APIA = ['2011-12-30T10:00:00Z', '2011-12-30T20:00:00Z', '2012-01-05T00:00:00Z', '2012-01-06T00:00:00Z'].map((t) =>
  Date.parse(t),
);
/** The day and hour of a moment, read straight from the zone database (not through period.ts), and quick. */
const formats = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => {
  let f = formats.get(tz);
  if (!f)
    formats.set(
      tz,
      (f = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
      })),
    );
  return f;
};
const dayOf = (t: number, tz: string) => fmt(tz).format(new Date(t)).slice(0, 10);
const hourOf = (t: number, tz: string) => {
  const f = fmt(tz).formatToParts(new Date(t));
  const v = (k: string) => f.find((x) => x.type === k)!.value;
  return `${v('year')}-${v('month')}-${v('day')} ${v('hour')}:00`;
};
const instant = fc.integer({ min: Date.UTC(2010, 0, 1), max: Date.UTC(2028, 0, 1) });
const zone = fc.constantFrom(...ZONES);
const oneDayAtATime = (t: number, tz: string) => tz !== 'America/St_Johns' || t >= Date.UTC(2011, 1, 1);

describe("days in the site's time zone (fast-check)", () => {
  test('"30 days" is 30 days at five past midnight and at noon alike', () => {
    fc.assert(
      fc.property(instant, zone, (t, tz) => {
        fc.pre(oneDayAtATime(t, tz) && tz !== 'Pacific/Apia');
        fc.pre(startOfLocalDay(new Date(t), tz).getTime() !== t);
        const count = (k: string) => dayCount(resolvePeriod(k, tz, new Date(t)));
        expect([
          count('today'),
          count('yesterday'),
          count('24h'),
          count('7d'),
          count('30d'),
          count('90d'),
          count('12m'),
        ]).toEqual([1, 1, 1, 7, 30, 90, 365]);
      }),
      { numRuns: 400 },
    );
    const morning = resolvePeriod('30d', 'Asia/Kolkata', new Date('2026-12-23T18:35:00Z'));
    expect(Math.round((morning.to.getTime() - morning.from.getTime()) / DAY)).toBe(29);
    expect(dayCount(morning)).toBe(30);
  });

  test('Santiago, 5 Sep 2027: the clocks jump from midnight to 1 am, so the day starts at 1 am', () => {
    const start = localMidnight(2027, 9, 5, 'America/Santiago');
    expect(start.toISOString()).toBe('2027-09-05T04:00:00.000Z');
    // 23:30 on the 4th is the 4th's, not the 5th's
    expect(startOfLocalDay(new Date('2027-09-05T03:30:00Z'), 'America/Santiago').toISOString()).toBe(
      '2027-09-04T04:00:00.000Z',
    );
  });

  test('every moment is on exactly one local day, and that day starts at its first moment', async () => {
    await fc.assert(
      fc.property(instant, zone, (t, tz) => {
        fc.pre(oneDayAtATime(t, tz));
        const at = new Date(t);
        const start = startOfLocalDay(at, tz);
        expect(start.getTime()).toBeLessThanOrEqual(t);
        expect(localDateKey(start, tz)).toBe(localDateKey(at, tz));
        // the moment before belongs to the day before
        expect(localDateKey(new Date(start.getTime() - 1), tz)).not.toBe(localDateKey(at, tz));
        // a day is 23 to 25 hours long, or 0 when a zone skipped it (Apia, 30 December 2011): never anything
        // else
        const [y, m, d] = localDateKey(at, tz).split('-').map(Number) as [number, number, number];
        const next = localMidnight(y, m, d + 1, tz).getTime();
        expect(next).toBeGreaterThan(t);
        const hours = (next - start.getTime()) / 3_600_000;
        expect(hours >= 23 && hours <= 25).toBe(true);
      }),
      { numRuns: 3000 },
    );
  });

  test('the days of a period are every local day in it, once each, in order', async () => {
    await fc.assert(
      fc.property(
        instant,
        zone,
        fc.constantFrom('7d', '30d', 'month', 'lastmonth'),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 20 }),
        (t, tz, key, spots) => {
          fc.pre(oneDayAtATime(t, tz));
          const p = resolvePeriod(key, tz, new Date(t));
          const keys = bucketKeys(p);
          // "this month" at the very first moment of the 1st has no moment in it yet
          if (p.to.getTime() <= p.from.getTime()) return void expect(keys).toEqual([]);
          expect([...keys].sort()).toEqual(keys);
          expect(new Set(keys).size).toBe(keys.length);
          // a short period is drawn by the hour: every local hour in it, counted a quarter-hour at a time
          // (Nepal is +5:45)
          if (p.interval === 'hour') {
            const hours = new Set<string>();
            for (let x = p.from.getTime(); x < p.to.getTime(); x += 900_000) hours.add(hourOf(x, tz));
            hours.add(hourOf(p.to.getTime() - 1, tz));
            return void expect(keys).toEqual([...hours].sort());
          }
          // any moment in the period falls on one of its days, so the days add up to the whole
          for (const s of spots) {
            const at = new Date(p.from.getTime() + Math.floor(s * (p.to.getTime() - p.from.getTime() - 1)));
            expect(keys).toContain(localDateKey(at, tz));
          }
          // and nothing else: counted another way, an hour at a time (every day is at least 23 hours long)
          const days = new Set<string>();
          for (let x = p.from.getTime(); x < p.to.getTime(); x += 3_600_000) days.add(dayOf(x, tz));
          days.add(dayOf(p.to.getTime() - 1, tz));
          expect(keys).toEqual([...days].sort());
          // "7 days" is today's date and the 6 before it. One less at exactly midnight, when today has no
          // moment yet, and one less when the date Samoa skipped is among them.
          if (key === '7d') {
            const today = dayOf(t, tz);
            const first = new Date(Date.parse(today) - 6 * DAY).toISOString().slice(0, 10);
            const empty = p.to.getTime() === startOfLocalDay(p.to, tz).getTime() ? 1 : 0;
            const never = tz === 'Pacific/Apia' && first <= LOST && LOST <= today ? 1 : 0;
            expect(keys.length).toBe(7 - empty - never);
          }
        },
      ),
      {
        numRuns: 300,
        examples: [
          ...APIA.map((t): [number, string, '7d', number[]] => [t, 'Pacific/Apia', '7d', [0, 0.5, 1]]),
          // Lord Howe Island, just after its clock went back by half an hour: the hour that had begun was
          // missing. Found by a run of this test.
          [1333207800001, 'Australia/Lord_Howe', 'month', [0]],
        ],
      },
    );
  }, 60_000);

  test('the last 24 hours have every local hour once, also where the clock moves by half an hour', () => {
    for (const tz of ['Australia/Lord_Howe', 'America/New_York', 'Asia/Kathmandu'])
      for (const day of ['2026-04-04', '2026-10-03', '2026-03-08', '2026-11-01'])
        for (let t = Date.parse(day) + 1; t < Date.parse(day) + 3 * DAY; t += 900_000) {
          const p = resolvePeriod('24h', tz, new Date(t));
          const hours = new Set<string>();
          for (let x = p.from.getTime(); x < p.to.getTime(); x += 900_000) hours.add(hourOf(x, tz));
          hours.add(hourOf(p.to.getTime() - 1, tz));
          expect([tz, t, bucketKeys(p)]).toEqual([tz, t, [...hours].sort()]);
        }
  });

  test('"yesterday" is the whole local day before today, 23 to 25 hours', async () => {
    await fc.assert(
      fc.property(instant, zone, (t, tz) => {
        const p = resolvePeriod('yesterday', tz, new Date(t));
        expect(p.to.getTime()).toBe(startOfLocalDay(new Date(t), tz).getTime());
        const hours = (p.to.getTime() - p.from.getTime()) / 3_600_000;
        // on 31 December 2011 in Samoa, yesterday is the day that never was: nothing in it, not the 29th's
        // visits
        if (tz === 'Pacific/Apia' && dayOf(t, tz) === '2011-12-31') return void expect(hours).toBe(0);
        expect(hours >= 23 && hours <= 25).toBe(true);
        expect(localDateKey(new Date(p.to.getTime() - 1), tz)).toBe(localDateKey(p.from, tz));
        expect(p.to.getTime() - p.from.getTime()).toBeLessThan(DAY + 3_600_001);
      }),
      { numRuns: 1500, examples: APIA.map((t): [number, string] => [t, 'Pacific/Apia']) },
    );
  });
});
