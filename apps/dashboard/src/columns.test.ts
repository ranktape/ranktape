import { describe, expect, test } from 'bun:test';
import { columnsOf, partsOf, signOf } from './columns';
import { compact } from './format';

const DAY = 86_400_000;
const day = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const point = (bucket: string, visitors: number, revenue = 0) => ({
  bucket,
  visitors,
  pageviews: visitors * 2,
  revenue,
});
/** `n` days ending on `last`, and as many `back` days earlier. */
const days = (last: string, n: number, back: number, now = (_: number) => 10, then = (_: number) => 10) => ({
  points: Array.from({ length: n }, (_, i) => point(day(last, i - n + 1), now(i), now(i) * 5)),
  previous: Array.from({ length: n }, (_, i) => point(day(last, i - n + 1 - back), then(i), then(i) * 5)),
});

describe('the columns of a period', () => {
  test('a week: every day against the same one a week earlier, by its name', () => {
    const { points, previous } = days(
      '2027-01-01',
      7,
      7,
      (i) => 10 + i,
      () => 12,
    );
    const { each, columns } = columnsOf(points, previous, 'day', 'visitors', { today: '2027-01-01' });
    expect(each).toBe('day');
    expect(columns.map((c) => c.label)).toEqual(['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Today']);
    expect(columns.map((c) => [c.now, c.before])).toEqual([
      [10, 12],
      [11, 12],
      [12, 12],
      [13, 12],
      [14, 12],
      [15, 12],
      [16, 12],
    ]);
  });
  test('a weekday is never drawn against another one', () => {
    // 30 days before 1 January is a Wednesday, and that is a Friday.
    const { points, previous } = days('2027-01-01', 30, 30);
    expect(columnsOf(points, previous, 'day', 'visitors').columns.every((c) => c.before === null)).toBe(true);
    const fair = days('2027-01-01', 30, 28);
    expect(columnsOf(fair.points, fair.previous, 'day', 'visitors').columns.every((c) => c.before === 10)).toBe(true);
  });
  test('the days before anybody was counted are not zeros', () => {
    const { points, previous } = days('2027-01-01', 7, 7);
    const { columns } = columnsOf(points, previous, 'day', 'visitors', { since: '2026-12-21' });
    // The first day itself was only counted from the first visit on.
    expect(columns.map((c) => c.before)).toEqual([null, null, null, 10, 10, 10, 10]);
  });
  test('30 days: each its own column, named once a week, the newest always', () => {
    const { points, previous } = days('2027-01-01', 30, 28);
    const { columns } = columnsOf(points, previous, 'day', 'visitors');
    expect(columns).toHaveLength(30);
    expect(columns.flatMap((c, i) => (c.label ? [[i, c.label]] : []))).toEqual([
      [1, 'Dec 4'],
      [8, 'Dec 11'],
      [15, 'Dec 18'],
      [22, 'Dec 25'],
      [29, 'Jan 1'],
    ]);
  });
  test('90 days: weeks, people as an average day and money added up', () => {
    const { points, previous } = days(
      '2027-01-01',
      90,
      91,
      () => 14,
      () => 7,
    );
    const people = columnsOf(points, previous, 'day', 'visitors');
    expect(people.each).toBe('week');
    expect(people.columns).toHaveLength(13);
    expect(people.columns.at(-1)).toMatchObject({ key: '2026-12-26', last: '2027-01-01', now: 14, before: 7 });
    const money = columnsOf(points, previous, 'day', 'revenue').columns;
    expect(money.at(-1)).toMatchObject({ now: 7 * 70, before: 7 * 35 });
    // The first has the six days that are left.
    expect(money[0]!.now).toBe(6 * 70);
    expect(people.columns.map((c) => c.label).filter(Boolean)).toEqual(['Oct', 'Nov', 'Dec']);
  });
  test('12 months: a month each, and a day at the edge is no month', () => {
    const { points, previous } = days('2027-01-01', 365, 364);
    const { each, columns } = columnsOf(points, previous, 'day', 'visitors');
    expect(each).toBe('month');
    expect(columns.map((c) => c.label)).toEqual([
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ]);
    expect(columns.at(-1)).toMatchObject({ key: '2026-12-01', last: '2027-01-01' });
  });
  test('whatever the dates, every day is in one column and nothing is lost', () => {
    for (let n = 1; n <= 400; n += 1) {
      const { points, previous } = days(
        '2026-11-29',
        n,
        7 * Math.ceil(n / 7),
        (i) => i + 1,
        (i) => 2 * i,
      );
      const { columns } = columnsOf(points, previous, 'day', 'revenue');
      expect(columns.reduce((t, c) => t + c.now, 0)).toBe(points.reduce((t, p) => t + p.revenue, 0));
      expect(columns.reduce((t, c) => t + c.before!, 0)).toBe(previous.reduce((t, p) => t + p.revenue, 0));
      expect(columns.length).toBeLessThanOrEqual(45);
      if (n <= 45) expect(columns.at(-1)!.label).not.toBe('');
    }
  });
  test('the hours of a day', () => {
    const at = (d: string, h: number) => `${d} ${String(h).padStart(2, '0')}:00`;
    const points = Array.from({ length: 24 }, (_, h) => point(at('2027-01-01', h), h));
    const previous = Array.from({ length: 24 }, (_, h) => point(at('2026-12-31', h), 2 * h));
    const { each, columns } = columnsOf(points, previous, 'hour', 'visitors');
    expect(each).toBe('hour');
    expect(columns.filter((c) => c.label).map((c) => c.label)).toEqual(['00:00', '06:00', '12:00', '18:00']);
    expect(columns[5]).toMatchObject({ now: 5, before: 10 });
    // Where the clocks changed an hour stands beside another: then it is held against nothing.
    expect(columnsOf(points, previous.slice(1), 'hour', 'visitors').columns.every((c) => c.before === null)).toBe(true);
  });
  test('nothing to compare with', () => {
    const { points } = days('2027-01-01', 7, 7);
    expect(columnsOf(points, undefined, 'day', 'visitors').columns.every((c) => c.before === null)).toBe(true);
  });
});

describe('what was gained and what was lost', () => {
  test('the parts add up to both', () => {
    for (const [now, before] of [
      [30, 20],
      [20, 30],
      [0, 9],
      [9, 0],
      [7, 7],
      [0, 0],
    ] as const) {
      const p = partsOf({ now, before });
      expect(p.stayed + p.gained).toBe(now);
      expect(p.stayed + p.lost).toBe(before);
      expect(Math.min(p.gained, p.lost)).toBe(0);
    }
  });
  test('with nothing to hold it against it is only itself', () =>
    expect(partsOf({ now: 12, before: null })).toEqual({ stayed: 12, gained: 0, lost: 0 }));
  test('a day of refunds is no column under the ground', () =>
    expect(partsOf({ now: -40, before: 10 })).toEqual({ stayed: 0, gained: 0, lost: 10 }));
});

describe('the sign', () => {
  const says = (now: number, before: number) => signOf(now, before, compact).says;
  test('more, less, the same', () => {
    expect(signOf(136, 100, compact)).toEqual({ way: 'up', says: '+36%' });
    expect(signOf(92, 100, compact)).toEqual({ way: 'down', says: '−8%' });
    expect(signOf(100, 100, compact)).toEqual({ way: 'same', says: '=' });
  });
  test('a change too small to say is the same', () =>
    expect(signOf(1001, 1000, compact)).toEqual({ way: 'same', says: '=' }));
  test('from nothing it is the number itself', () =>
    expect([says(45, 0), says(0, 0), says(12_300, 0)]).toEqual(['+45', '=', '+12.3K']));
  test('many times as much is said in times', () => expect([says(45, 3), says(32, 3)]).toEqual(['×15', '+967%']));
  test('everything gone is all of it', () => expect(says(0, 8)).toBe('−100%'));
});
