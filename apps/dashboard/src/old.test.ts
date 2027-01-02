import { describe, expect, test } from 'bun:test';
import type { OldLine } from '@ranktape/shared/src/old/days';
import { drawn, inDates, laid, ownFrom, soft, wantsOld, whereTheyShow } from './old';

const line = (id: string, days: OldLine['days'], more: Partial<OldLine> = {}): OldLine => ({
  id,
  name: id,
  views: 'page views',
  from: days[0]?.[0] ?? '2025-01-01',
  to: days.at(-1)?.[0] ?? '2025-01-31',
  visits: 0,
  pages: 0,
  clock: null,
  days,
  ...more,
});
const week = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07'];

describe('old numbers on the chart', () => {
  test('asked for only where a day is one number', () => {
    const ask = (r: object) =>
      wantsOld(
        { period: '30d', from: undefined, to: undefined, filters: {}, ...r } as Parameters<typeof wantsOld>[0],
        'Asia/Kolkata',
      );
    expect(ask({})).toBe(true);
    expect(ask({ period: '12m' })).toBe(true);
    expect(ask({ period: 'today' })).toBe(false);
    expect(ask({ period: '24h' })).toBe(false);
    expect(ask({ period: 'custom', from: '2026-03-01', to: '2026-03-02' })).toBe(false);
    expect(ask({ period: 'custom', from: '2026-03-01', to: '2026-03-03' })).toBe(true);
    // Google can't tell which of its people came from Reddit the way we do: a filtered chart is ours alone.
    expect(ask({ filters: { source: 'Reddit' } })).toBe(false);
  });

  test("our own first day, in the site's own time", () => {
    // 3 March 20:00 UTC is already the 4th in India.
    const at = Date.UTC(2026, 2, 3, 20);
    expect(ownFrom(week, at, 'Asia/Kolkata')).toBe(3);
    expect(ownFrom(week, at, 'UTC')).toBe(2);
    expect(ownFrom(week, null, 'UTC')).toBe(7);
    expect(ownFrom(week, undefined, 'UTC')).toBe(0);
    expect(ownFrom(week, Date.UTC(2026, 5, 1), 'UTC')).toBe(7);
    expect(ownFrom(week, Date.UTC(2025, 5, 1), 'UTC')).toBe(0);
  });

  test('they show by themselves only where we have nothing of our own', () => {
    const before = line('plausible', [
      ['2026-03-01', 5, 6, 7],
      ['2026-03-02', 5, 6, 7],
    ]);
    const beside = line('ga4', [
      ['2026-03-05', 5, 6, 7],
      ['2026-03-06', 5, 6, 7],
      ['2026-03-07', 5, 6, 7],
    ]);
    expect(drawn([before], week, 3, null)?.id).toBe('plausible');
    // Google goes on counting beside us: its line is there to be pressed, not drawn over ours unasked.
    expect(drawn([beside], week, 0, null)).toBeNull();
    expect(drawn([beside], week, 3, null)).toBeNull();
    expect(drawn([beside], week, 0, 'ga4')?.id).toBe('ga4');
    expect(drawn([before, beside], week, 3, null)?.id).toBe('plausible');
    expect(drawn([before, beside], week, 3, 'ga4')?.id).toBe('ga4');
    expect(drawn([before, beside], week, 3, 'off')).toBeNull();
    // The one they chose has nothing in these dates: the one that has.
    expect(drawn([before, line('matomo', [])], week, 3, 'matomo')?.id).toBe('plausible');
    expect(drawn([before], week, 7, null)?.id).toBe('plausible');
    expect(inDates([before, beside, line('umami', [])]).map((l) => l.id)).toEqual(['ga4', 'plausible']);
  });

  test('a day with nobody is a zero inside its time, and nothing outside it', () => {
    const l = line('fathom', [
      ['2026-03-02', 5, 6, 7],
      ['2026-03-04', 1, 2, 3],
    ]);
    expect(laid(l, week)).toEqual([null, [5, 6, 7], [0, 0, 0], [1, 2, 3], null, null, null]);
    // Its time is all it has, not only what these dates show of it.
    expect(laid({ ...l, from: '2025-01-01', to: '2026-03-05' }, week)[0]).toEqual([0, 0, 0]);
  });

  test('after they are brought, the chart opens on dates that show them', () => {
    const now = new Date('2026-12-28T06:00:00Z');
    const show = (from: string, to: string) => whereTheyShow(from, to, 'Asia/Kolkata', now);
    expect(show('2023-01-01', '2026-12-27').period).toBe('12m');
    expect(show('2026-10-05', '2026-12-27').period).toBe('90d');
    expect(show('2026-12-01', '2026-12-27').period).toBe('30d');
    // Ended before the last twelve months began: their own newest year.
    expect(show('2019-01-01', '2022-06-30')).toEqual({ period: 'custom', from: '2021-07-01', to: '2022-06-30' });
    expect(show('2022-03-01', '2022-06-30')).toEqual({ period: 'custom', from: '2022-03-01', to: '2022-06-30' });
  });

  test('nine years fit a small picture, and an empty week pulls the line down', () => {
    const day = (n: number) => new Date(Date.UTC(2017, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
    const steady = Array.from({ length: 3285 }, (_, i) => ({ date: day(i), visits: 40 }));
    expect(soft(steady, 90)).toHaveLength(90);
    expect(soft(steady, 90).every((v) => v === 40)).toBe(true);
    expect(
      soft(
        [
          { date: day(0), visits: 10 },
          { date: day(3), visits: 30 },
        ],
        90,
      ),
    ).toEqual([10, 0, 0, 30]);
    expect(soft([{ date: day(0), visits: 10 }], 90)).toEqual([10]);
    expect(soft([], 90)).toEqual([]);
  });
});
