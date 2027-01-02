import { describe, expect, test } from 'bun:test';
import { MILESTONES, STAGES, buildJourney, crossings, stageOf } from './journey';
import { GO } from '../../../dashboard/src/journeyGo';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

describe('stages by age', () => {
  test('first day until day 7, first week until 30, first month until 90, three months until a year, then one year', () => {
    expect([0, 6, 7, 29, 30, 89, 90, 364, 365, 900].map(stageOf)).toEqual([
      'day',
      'day',
      'week',
      'week',
      'month',
      'month',
      'quarter',
      'quarter',
      'year',
      'year',
    ]);
  });
});

describe('milestones come only from data', () => {
  test('a new site: day 1, nothing reached, and the next step is the script', () => {
    const j = buildJourney({}, START, START + 3 * 3_600_000);
    expect([j.day, j.stage]).toEqual([0, 'day']);
    expect(j.milestones.every((m) => m.at === null)).toBe(true);
    expect(j.next?.id).toBe('visit');
    expect(j.sentence).toBe('Day 1 with RankTape. 0 of 15 milestones reached. Next: first visit counted.');
    expect(j.stages.find((s) => s.current)?.id).toBe('day');
  });

  test('the journey starts at the first visit counted when that came before the site was added (imported visits)', () => {
    const j = buildJourney({ visit: START - 10 * DAY }, START, START);
    expect([j.startedAt, j.day, j.stage]).toEqual([START - 10 * DAY, 10, 'week']);
  });

  test('next is what is missing in this stage or an earlier one, before anything later', () => {
    // Day 40: the first-day ones done but Google never connected, and a sale already made.
    const found = { visit: START, test: START + DAY, 'visits-100': START + 5 * DAY, sale: START + 20 * DAY };
    const j = buildJourney(found, START, START + 40 * DAY);
    expect(j.stage).toBe('month');
    expect(j.next?.id).toBe('google-connected');
    expect(j.stages.map((s) => [s.id, s.done, s.of])).toEqual([
      ['day', 2, 3],
      ['week', 1, 4],
      ['month', 1, 4],
      ['quarter', 0, 3],
      ['year', 0, 1],
    ]);
  });

  test('with this stage done, next looks ahead; a year is reached only by time, and is next only when nothing else is left', () => {
    const all = Object.fromEntries(MILESTONES.filter((m) => m.stage === 'day').map((m) => [m.id, START]));
    expect(buildJourney(all, START, START + DAY).next?.id).toBe('visits-100');
    const everything = Object.fromEntries(MILESTONES.filter((m) => m.id !== 'year').map((m) => [m.id, START + DAY]));
    const before = buildJourney(everything, START, START + 200 * DAY);
    expect([before.next?.id, before.milestones.find((m) => m.id === 'year')?.at]).toEqual(['year', null]);
    expect(before.sentence).toEndWith('14 of 15 milestones reached. Next: one year of growing.');
    const after = buildJourney(everything, START, START + 400 * DAY);
    expect(after.milestones.find((m) => m.id === 'year')?.at).toBe(START + 365 * DAY);
    expect(after.stage).toBe('year');
    expect([after.next, after.sentence]).toEqual([
      null,
      'Day 401 with RankTape. 15 of 15 milestones reached. Every milestone reached.',
    ]);
  });
});

describe('visit marks', () => {
  test('the first day the running total reaches each mark', () => {
    const days = [
      { d: '2026-01-01', v: 40 },
      { d: '2026-01-02', v: 70 },
      { d: '2026-01-03', v: 900 },
      { d: '2026-01-04', v: 5 },
    ];
    const got = crossings(days, [100, 1000, 10000]);
    expect(got.get(100)).toBe(Date.UTC(2026, 0, 2));
    expect(got.get(1000)).toBe(Date.UTC(2026, 0, 3));
    expect(got.has(10000)).toBe(false);
  });
});

describe('each next step leads somewhere', () => {
  test('every milestone but the year itself has a screen on the dashboard, and no screen is left for one that is gone', () => {
    const ids = MILESTONES.map((m) => m.id).filter((id) => id !== 'year');
    expect(Object.keys(GO).sort()).toEqual([...ids].sort());
  });

  test('the stage names fit five across a phone', () => {
    for (const s of STAGES) expect(s.label.length).toBeLessThanOrEqual(7);
  });
});
