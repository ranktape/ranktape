import { describe, expect, test } from 'bun:test';
import { mondayOf, whoCameBack } from './whoback';

/** Rows as the database gives them: only the weeks somebody came back in. */
const row = (cohort: string, n: number, people: number) => ({ cohort, n, people });

describe('who comes back', () => {
  test('a group nobody came back from counts as nobody, not as no group', () => {
    const r = whoCameBack(
      [
        row('2026-11-02', 0, 4),
        row('2026-11-02', 1, 1),
        row('2026-11-09', 0, 4),
        row('2026-12-14', 0, 2),
        row('2026-12-14', 1, 1),
      ],
      '2026-12-21',
    );
    expect(r.cohorts.map((c) => c.counts)).toEqual([
      [4, 1, 0, 0, 0, 0, 0, 0],
      [4, 0, 0, 0, 0, 0, 0],
      [2, 1],
    ]);
    expect(r.average.slice(0, 5)).toEqual([100, 12.5, 0, 0, 0]);
  });

  test('the week still going is shown, and not averaged until it is over', () => {
    const rows = [row('2026-12-14', 0, 10), row('2026-12-14', 1, 3)];
    expect(whoCameBack(rows, '2026-12-21')).toEqual({
      cohorts: [{ cohort: '2026-12-14', size: 10, weeks: [100, 30], counts: [10, 3] }],
      average: [100, null],
    });
    expect(whoCameBack(rows, '2026-12-28').average).toEqual([100, 30, null]);
  });

  test('a site on its first week, and one with nobody to recognise', () => {
    expect(whoCameBack([row('2026-12-21', 0, 5)], '2026-12-21')).toEqual({
      cohorts: [{ cohort: '2026-12-21', size: 5, weeks: [100], counts: [5] }],
      average: [null],
    });
    expect(whoCameBack([], '2026-12-21')).toEqual({ cohorts: [], average: [] });
  });

  test("the week turns at Monday midnight on the site's own calendar, over New Year too", () => {
    expect(mondayOf(new Date('2026-12-20T23:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-21');
    expect(mondayOf(new Date('2026-12-20T23:30:00Z'), 'Europe/London')).toBe('2026-12-14');
    expect(mondayOf(new Date('2027-01-03T12:00:00Z'), 'UTC')).toBe('2026-12-28');
    // a clock change inside the weeks between moves no group by a week
    const r = whoCameBack([row('2026-10-26', 0, 1)], mondayOf(new Date('2026-11-09T05:30:00Z'), 'America/New_York'));
    expect(r.cohorts[0]!.counts).toEqual([1, 0, 0]);
  });
});
