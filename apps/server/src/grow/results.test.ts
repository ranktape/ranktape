import { describe, expect, test } from 'bun:test';
import { groupByDay, judge, judgeChange, pathMatch, type PageDaily, type Totals } from './results';
import { simulate } from './proof.sim';
import type { Deploy } from './deploys';
import type { GoogleUpdate } from '../google/updates';

const DAY = 86_400_000;
const addDays = (key: string, n: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function series(start: string, n: number, f: (i: number) => number): Map<string, Totals> {
  const m = new Map<string, Totals>();
  for (let i = 0; i < n; i++) m.set(addDays(start, i), { visits: Math.round(f(i)), google: 0, ai: 0, money: 0 });
  return m;
}
const wobble = (i: number) => [0, 3, -2, 4, -3, 1, -1][i % 7]!;

const START = '2026-01-01';
const LIVE = addDays(START, 200);
const LATER = addDays(LIVE, 60);

describe('what each change did', () => {
  test('a real jump in visits is "helped", a real fall is "hurt", the same as always is "no change"', () => {
    const up = series(START, 260, (i) => (i > 200 ? 150 : 100) + wobble(i));
    const down = series(START, 260, (i) => (i > 200 ? 60 : 100) + wobble(i));
    const flat = series(START, 260, (i) => 100 + wobble(i));
    for (const days of [7, 14, 28] as const) {
      expect(judge(up, LIVE, days, LATER, []).verdict).toBe('helped');
      expect(judge(down, LIVE, days, LATER, []).verdict).toBe('hurt');
      expect(judge(flat, LIVE, days, LATER, []).verdict).toBe('no_change');
    }
    const r = judge(up, LIVE, 7, LATER, []);
    expect(r.before?.visits).toBe(7 * 100 + [0, 3, -2, 4, -3, 1, -1].reduce((s, x) => s + x, 0));
    expect(r.change).toBeGreaterThan(0.45);
    expect(r.estimate).toBeCloseTo(0.5, 1);
    expect(r.clear_on_day).toBe(7);
    expect(r.control).toBe('past');
    expect(r.said).toStartWith('Helped: about 50% more visits than in the 4 weeks before');
  });

  test('a site that grows by itself is never "helped" for growing as fast as before', () => {
    const growing = series(START, 260, (i) => 100 * 1.1 ** (i / 7));
    for (const days of [7, 14, 28] as const) {
      const r = judge(growing, LIVE, days, LATER, []);
      expect(r.change).toBeGreaterThan(0.09);
      expect(r.verdict).not.toBe('helped');
      expect(r.verdict).toBe('too_few');
      expect(r.smallest).toBeGreaterThan(0.5);
    }
    const jump = series(START, 260, (i) => 100 * 1.02 ** (i / 7) * (i > 200 ? 1.6 : 1) + wobble(i));
    expect(judge(jump, LIVE, 28, LATER, []).verdict).toBe('helped');
  });

  test('on a site that swings a lot, a 20% rise is still inside its normal', () => {
    const noisy = series(START, 260, (i) => (i > 200 ? 120 : Math.floor((i - 4) / 7) % 2 ? 100 : 140));
    const r = judge(noisy, LIVE, 7, LATER, []);
    expect(r.change).toBeCloseTo(0.2, 2);
    expect(r.smallest!).toBeGreaterThan(Math.abs(r.estimate!));
    expect(r.verdict).toBe('no_change');
  });

  test('before the days have passed it says when the result is ready', () => {
    const flat = series(START, 205, (i) => 100 + wobble(i));
    const r = judge(flat, LIVE, 7, addDays(LIVE, 7), []);
    expect(r.verdict).toBe('too_early');
    expect(r.ready_on).toBe(addDays(LIVE, 8));
    expect(r.said).toBe(`Too early: the 7-day look is ready on ${addDays(LIVE, 8)}.`);
    expect(
      judge(
        series(START, 210, (i) => 100 + wobble(i)),
        LIVE,
        7,
        addDays(LIVE, 8),
        [],
      ).verdict,
    ).not.toBe('too_early');
  });

  test('with too few visits to tell, it says so instead of guessing', () => {
    const tiny = series(START, 260, (i) => (i > 200 ? 6 : 2));
    const r = judge(tiny, LIVE, 7, LATER, []);
    expect(r.verdict).toBe('too_few');
    expect(r.said).toStartWith('Too small to tell');
  });

  test('without about 9 weeks of visits before the release, it is too small to tell yet', () => {
    const young = series(addDays(LIVE, -40), 100, (i) => (i > 40 ? 200 : 100) + wobble(i));
    const r = judge(young, LIVE, 28, LATER, []);
    expect(r.verdict).toBe('too_few');
    expect(r.smallest).toBeNull();
    expect(r.said).toBe(
      'Too small to tell yet: RankTape learns how much a site moves by itself from about 9 weeks of visits before a release.',
    );
  });

  test('the day it went live counts on neither side', () => {
    const spike = series(START, 260, (i) => (i === 200 ? 5000 : 100 + wobble(i)));
    const r = judge(spike, LIVE, 7, LATER, []);
    expect(r.verdict).toBe('no_change');
    expect(r.after!.visits).toBeLessThan(800);
    expect(r.before!.visits).toBeLessThan(800);
  });

  test('one big day after the release does not make it a win', () => {
    const linked = series(START, 260, (i) => (i === 203 ? 800 : 100 + wobble(i)));
    const r = judge(linked, LIVE, 7, LATER, []);
    expect(r.change!).toBeGreaterThan(0.9);
    expect(Math.abs(r.estimate!)).toBeLessThan(0.1);
    expect(r.verdict).not.toBe('helped');
  });

  test('another change inside the days after is named, because the two cannot be told apart', () => {
    const flat = series(START, 260, (i) => 100 + wobble(i));
    const r7 = judge(flat, LIVE, 7, LATER, [LIVE, addDays(LIVE, 3), addDays(LIVE, 20)]);
    expect(r7.overlaps).toBe(1);
    expect(r7.said).toEndWith('1 other change went live in these days, so their results mix.');
    expect(judge(flat, LIVE, 28, LATER, [LIVE, addDays(LIVE, 3), addDays(LIVE, 20)]).overlaps).toBe(2);
  });

  test("changes on the same day, in the site's own time zone, are one change; they name pages only if each one did", () => {
    const d = (id: string, iso: string, extra: Partial<Deploy> = {}): Deploy => ({
      id,
      site_id: 's',
      source: 'cli',
      sha: 'abcdef1234',
      message: '',
      url: '',
      page: '',
      at: Date.parse(iso),
      ...extra,
    });
    const deploys = [
      d('a', '2026-12-01T10:00:00Z', { message: 'New pricing page', pages: ['/pricing'] }),
      d('b', '2026-12-01T18:00:00Z', { message: 'New pricing page', pages: ['/pricing', '/compare/*'] }),
      d('c', '2026-12-01T23:30:00Z', { source: 'tracker', page: '/blog' }),
    ];
    const london = groupByDay(deploys, 'Europe/London');
    expect(london.map((g) => [g.day, g.ids])).toEqual([['2026-12-01', ['a', 'b', 'c']]]);
    expect(london[0]!.what).toEqual(['New pricing page', 'A new version of /blog']);
    expect(london[0]!.pages).toEqual([]);
    const india = groupByDay(deploys, 'Asia/Kolkata');
    expect(india.map((g) => [g.day, g.ids])).toEqual([
      ['2026-12-02', ['c']],
      ['2026-12-01', ['a', 'b']],
    ]);
    expect(india[1]!.pages).toEqual(['/pricing', '/compare/*']);
  });

  test('pages a release names become paths and sections; "the whole site" is not a page list', () => {
    expect(pathMatch(['/pricing', 'https://example.com/blog/post?x=1#top', 'docs/', '/compare/*'])).toEqual({
      exact: ['/pricing', '/pricing/', '/blog/post', '/blog/post/', '/docs/', '/docs'],
      prefixes: ['/compare/'],
    });
    expect(pathMatch(['/*'])).toBeNull();
    expect(pathMatch(['  '])).toBeNull();
  });
});

describe('Google is moving', () => {
  const core: GoogleUpdate = {
    name: 'March 2026 core update',
    start: '2026-03-27',
    end: '2026-04-08',
    url: 'https://status.search.google.com/incidents/7eTbAa2jWdToLkraZj5y',
  };
  const spam: GoogleUpdate = {
    name: 'March 2026 spam update',
    start: '2026-03-24',
    end: '2026-03-25',
    url: 'https://status.search.google.com/incidents/VbnSXAH4SmEcxPtx4YSD',
  };
  const later: GoogleUpdate = {
    name: 'May 2026 core update',
    start: '2026-05-21',
    end: '2026-06-02',
    url: 'https://status.search.google.com/incidents/wdAXJk6LRRihEjpzEeWE',
  };
  const live = '2026-04-01';
  const flat = series('2025-06-01', 400, (i) => 100 + wobble(i));

  test('a verdict whose days overlap a Google ranking update says so, in plain words', () => {
    const r = judge(flat, live, 7, '2026-06-30', [], [core, later]);
    expect(r.google.map((u) => u.name)).toEqual(['March 2026 core update']);
    expect(r.said).toEndWith(
      "Google's March 2026 core update was rolling out in these days, so part of the move may be Google's.",
    );
    const two = judge(flat, live, 7, '2026-06-30', [], [core, spam]);
    expect(two.said).toContain(
      "Google's March 2026 core update and March 2026 spam update were rolling out in these days",
    );
  });

  test('an update outside the days compared is not mentioned', () => {
    const r = judge(flat, live, 28, '2026-06-30', [], [later]);
    expect(r.google).toEqual([]);
    expect(r.said).not.toContain('Google');
  });

  test('an update still rolling out (no end yet) counts to today', () => {
    const rolling: GoogleUpdate = { ...later, start: '2026-04-20', end: null };
    expect(judge(flat, live, 28, '2026-06-30', [], [rolling]).google).toEqual([rolling]);
    expect(judge(flat, live, 7, '2026-06-30', [], [rolling]).google).toEqual([]);
  });

  test('measured against untouched pages, the words say that takes most of Google out', () => {
    const pages: PageDaily = new Map(
      [...flat.keys()].map((k, i) => [k, { touched: 30 + wobble(i), rest: 70 + wobble(i + 3) }]),
    );
    const r = judge(flat, live, 14, '2026-06-30', [], [core], pages);
    expect(r.control).toBe('pages');
    expect(r.said).toEndWith(
      "Google's March 2026 core update was rolling out in these days too; measuring against the untouched pages takes most of that out.",
    );
  });
});

describe('the pages it changed, against the rest of the site', () => {
  const days = 260;
  const shock = (i: number) => (i > 201 ? 0.75 : 1);
  const daily = series(START, days, (i) => 200 * shock(i) + wobble(i));
  const pagesOf = (lift: number): PageDaily =>
    new Map(
      [...daily.keys()].map((k, i) => [
        k,
        {
          touched: Math.round(60 * shock(i) * (i > 200 ? 1 + lift : 1)) + wobble(i),
          rest: Math.round(140 * shock(i)) + wobble(i + 2),
        },
      ]),
    );

  test("the site's own past blames the release for Google's fall; the untouched pages don't", () => {
    expect(judge(daily, LIVE, 14, LATER, []).verdict).toBe('hurt');
    const r = judge(daily, LIVE, 14, LATER, [], [], pagesOf(0));
    expect(r.control).toBe('pages');
    expect(r.verdict).toBe('no_change');
  });

  test('a real rise on the changed pages shows through the fall', () => {
    const r = judgeChange(daily, LIVE, LATER, [], [], pagesOf(0.6));
    expect(r.control).toBe('pages');
    expect(r.checkpoints.map((c) => c.verdict)).toEqual(['helped', 'helped', 'helped']);
    expect(r.checkpoints[0]!.said).toMatch(
      /^Helped: the pages it changed got about (59|60|61)% more visits, measured against the rest of the site/,
    );
    expect(r.so_far?.verdict).toBe('helped');
  });

  test('pages with too few visits before the release fall back to the whole site', () => {
    const empty: PageDaily = new Map([...daily.keys()].map((k) => [k, { touched: 0, rest: 200 }]));
    expect(judge(daily, LIVE, 14, LATER, [], [], empty).control).toBe('past');
  });
});

describe('false alarms (Measured on simulated sites: see proof.sim.ts for the model)', () => {
  test('a release that changed nothing is called helped or hurt at most 1 time in 20, at any of its three results', () => {
    const SITES = 150;
    const rates: Record<number, number> = {};
    for (const level of [20, 50, 200]) {
      let alarms = 0;
      for (let s = 0; s < SITES; s++) {
        const site = simulate({ seed: 424_242 + level * 10_000 + s, level, history: 182 });
        const daily = new Map(site.total.map((v, i) => [addDays(START, i), { visits: v, google: 0, ai: 0, money: 0 }]));
        const day = addDays(START, site.release);
        const today = addDays(day, 40);
        const verdicts = ([7, 14, 28] as const).map((n) => judge(daily, day, n, today, []).verdict);
        if (verdicts.some((v) => v === 'helped' || v === 'hurt')) alarms++;
      }
      rates[level] = alarms / SITES;
    }
    console.log(
      'false alarms, whole site (20 / 50 / 200 a day):',
      Object.values(rates)
        .map((r) => `${(r * 100).toFixed(1)}%`)
        .join(' / '),
    );
    for (const r of Object.values(rates)) expect(r).toBeLessThanOrEqual(0.05);
  }, 120_000);
});
