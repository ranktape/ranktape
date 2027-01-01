import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { bucketKeys, dayCount, localDateKey, localMidnight, resolvePeriod, startOfLocalDay } from './period';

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
const LOST = '2011-12-30';
const APIA = ['2011-12-30T10:00:00Z', '2011-12-30T20:00:00Z', '2012-01-05T00:00:00Z', '2012-01-06T00:00:00Z'].map((t) =>
  Date.parse(t),
);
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
        expect(localDateKey(new Date(start.getTime() - 1), tz)).not.toBe(localDateKey(at, tz));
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
          if (p.to.getTime() <= p.from.getTime()) return void expect(keys).toEqual([]);
          expect([...keys].sort()).toEqual(keys);
          expect(new Set(keys).size).toBe(keys.length);
          if (p.interval === 'hour') {
            const hours = new Set<string>();
            for (let x = p.from.getTime(); x < p.to.getTime(); x += 900_000) hours.add(hourOf(x, tz));
            hours.add(hourOf(p.to.getTime() - 1, tz));
            return void expect(keys).toEqual([...hours].sort());
          }
          for (const s of spots) {
            const at = new Date(p.from.getTime() + Math.floor(s * (p.to.getTime() - p.from.getTime() - 1)));
            expect(keys).toContain(localDateKey(at, tz));
          }
          const days = new Set<string>();
          for (let x = p.from.getTime(); x < p.to.getTime(); x += 3_600_000) days.add(dayOf(x, tz));
          days.add(dayOf(p.to.getTime() - 1, tz));
          expect(keys).toEqual([...days].sort());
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
        examples: APIA.map((t): [number, string, '7d', number[]] => [t, 'Pacific/Apia', '7d', [0, 0.5, 1]]),
      },
    );
  }, 60_000);

  test('"yesterday" is the whole local day before today, 23 to 25 hours', async () => {
    await fc.assert(
      fc.property(instant, zone, (t, tz) => {
        const p = resolvePeriod('yesterday', tz, new Date(t));
        expect(p.to.getTime()).toBe(startOfLocalDay(new Date(t), tz).getTime());
        const hours = (p.to.getTime() - p.from.getTime()) / 3_600_000;
        if (tz === 'Pacific/Apia' && dayOf(t, tz) === '2011-12-31') return void expect(hours).toBe(0);
        expect(hours >= 23 && hours <= 25).toBe(true);
        expect(localDateKey(new Date(p.to.getTime() - 1), tz)).toBe(localDateKey(p.from, tz));
        expect(p.to.getTime() - p.from.getTime()).toBeLessThan(DAY + 3_600_001);
      }),
      { numRuns: 1500, examples: APIA.map((t): [number, string] => [t, 'Pacific/Apia']) },
    );
  });
});
