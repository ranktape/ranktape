import { describe, expect, test } from 'bun:test';
import { moved, needsOf, pressing, reallyFell } from './glance';

const NOW = Date.UTC(2026, 11, 24, 12);
const H = 3_600_000;
const base: Parameters<typeof needsOf>[0] = {
  id: 's',
  visitors: 1500,
  visitors_before: 1500,
  revenue: 0,
  online: 0,
  last_visit_at: NOW - H,
  days: Array.from({ length: 30 }, () => 50),
  google: { clicks: 400, before: 390, to: '2026-12-21' },
  report: null,
  month: '2026-11',
  month_made: false,
  sent_before: false,
  said: null,
  new_yes: 0,
  created_at: 0,
  paused: false,
};
const said = (x: Partial<typeof base>) => needsOf({ ...base, ...x }, NOW).map((n) => n.text);

describe('what needs somebody', () => {
  test('a site that is well says nothing', () => expect(said({})).toEqual([]));

  test('quiet is news only when people usually come', () => {
    // Three days of nobody at the end, on a site 50 people open a day.
    const days = [...Array.from({ length: 26 }, () => 50), 20, 0, 0, 0];
    expect(said({ last_visit_at: NOW - 75 * H, days })).toEqual(['Nobody for 3 days, usually 50 a day']);
    // The same three days on a site one person opens a day: that happens.
    expect(
      said({
        last_visit_at: NOW - 75 * H,
        days: days.map((n) => (n ? 1 : 0)),
        visitors: 27,
        visitors_before: 30,
        google: null,
      }),
    ).toEqual([]);
    // Eight hours of night are not quiet.
    expect(said({ last_visit_at: NOW - 8 * H })).toEqual([]);
    expect(
      said({ last_visit_at: null, visitors: 0, visitors_before: 400, days: base.days.map(() => 0), google: null }),
    ).toEqual(['Nobody for 30 days']);
  });

  test('a fall is said when chance alone would not do it', () => {
    expect(reallyFell(60, 100, 0.2)).toBe(true);
    expect(reallyFell(21, 30, 0.2)).toBe(false);
    expect(reallyFell(85, 100, 0.2)).toBe(false);
    expect(said({ google: { clicks: 240, before: 400, to: '2026-12-21' } })).toEqual(['Google sends 40% fewer']);
    expect(said({ visitors: 900 })).toEqual(['40% fewer people']);
  });

  test('a small wobble is not shown as a change', () => {
    expect([moved(1920, 2010), moved(8455, 5976), moved(763, 670), moved(9, 3)]).toEqual([false, true, true, false]);
  });

  test('a site nobody can reach stands above a client who wrote, and both above a slow month', () => {
    const order = (['people_down', 'quiet', 'wrote'] as const)
      .map((kind) => ({ kind, text: '' }))
      .sort((a, b) => pressing([a]) - pressing([b]));
    expect(order.map((n) => n.kind)).toEqual(['quiet', 'wrote', 'people_down']);
    expect(pressing([])).toBeGreaterThan(pressing([{ kind: 'no_tag', text: '' }]));
  });

  test("Google's numbers that stopped are not read as a fall", () => {
    expect(said({ google: { clicks: 10, before: 400, to: '2026-12-10' } })).toEqual([
      "Google's numbers stopped 14 days ago",
    ]);
  });

  test('a client who answered comes before a number that moved, and a month ready to send comes after', () => {
    const report = {
      id: 'r',
      period: '2026-11',
      link: '',
      made_at: 1,
      sent_at: null,
      opens: 0,
      last_open_at: null,
      yes: 0,
      unread: 0,
    };
    expect(
      said({
        said: 'Can we add the price page?',
        new_yes: 2,
        google: { clicks: 240, before: 400, to: '2026-12-21' },
        report,
        sent_before: true,
      }),
    ).toEqual([
      'Wrote back: “Can we add the price page?”',
      'Said go ahead to 2 steps',
      'Google sends 40% fewer',
      "November's report is ready to send",
    ]);
    // Somebody who never sent a report isn't chased about one.
    expect(said({ report })).toEqual([]);
  });

  test('a site added a day ago with no visit is asked about its line, a new one is left alone', () => {
    const empty = { last_visit_at: null, visitors: 0, visitors_before: 0, days: base.days.map(() => 0), google: null };
    expect(said({ ...empty, created_at: NOW - 30 * H })).toEqual(['No visit yet. Is the line on the site?']);
    expect(said({ ...empty, created_at: NOW - 2 * H })).toEqual([]);
  });
});
