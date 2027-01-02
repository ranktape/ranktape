import { describe, expect, test } from 'bun:test';
import type { GscRow } from '../db/clickhouse';
import { nb, rng } from '../notice/bench';
import { googleSeries } from '../notice/data';
import type { SegRow } from '../notice/diagnose';
import type { DeployFact, GuardFacts } from '../notice/doubt';
import { think, type NightData } from '../notice/think';
import { searchSides } from '../grow/impact';
import {
  MIN_PAIRS,
  addUpSpellings,
  ageOf,
  backtest,
  band,
  finalRule,
  likelyEnd,
  pairsAt,
  readStamp,
  revisedDays,
  type DayRead,
  type Pair,
} from './fresh';

/**
 * Search Console's fresh days (gsc/fresh.ts): which days are final, that a day Google is still counting never
 * makes a verdict, and the "will probably end near" band.
 */

const DAY = 86_400_000;
const days = (n: number, last: string) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.parse(`${last}T00:00:00Z`) - (n - 1 - i) * DAY).toISOString().slice(0, 10),
  );

describe('final or still counting', () => {
  test("Google's line: every day before first_incomplete_date is final, that day and later still count", () => {
    const isFinal = finalRule('2026-12-19', null);
    expect(['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'].map(isFinal)).toEqual([true, true, false, false]);
  });

  test('without the line, only the days Google gives when asked for final data are final', () => {
    const isFinal = finalRule(undefined, ['2026-12-16', '2026-12-17']);
    expect(['2026-12-16', '2026-12-17', '2026-12-18'].map(isFinal)).toEqual([true, true, false]);
    // Nothing to go on is never "final".
    expect(finalRule(null, null)('2020-01-01')).toBe(false);
    // A line that isn't a date is not trusted.
    expect(finalRule('soon', ['2026-12-16'])('2026-12-17')).toBe(false);
  });
});

describe('two spellings of one page', () => {
  test('are added up into one row, with the position weighted by times shown (old code: one of them was lost)', () => {
    const row = (page: string, clicks: number, impressions: number, position: number): GscRow => ({
      site_id: 's',
      date: '2026-12-20',
      query: 'q',
      page,
      country: '',
      device: '',
      clicks,
      impressions,
      position,
    });
    const out = addUpSpellings([row('a.com/x', 10, 100, 2), row('a.com/x', 2, 300, 6), row('a.com/y', 1, 10, 9)]);
    expect(out.map((r) => [r.page, r.clicks, r.impressions, r.position])).toEqual([
      ['a.com/x', 12, 400, 5],
      ['a.com/y', 1, 10, 9],
    ]);
  });
});

// a fresh day never makes a verdict

const JUDGED = '2026-12-22';
const GOOGLE_DAY = '2026-12-19';
const normalGuard: GuardFacts = {
  dayOver: true,
  savesStuckMs: 0,
  lostRows: 0,
  googleIn: null,
  hours: { now: new Array(24).fill(8), usual: new Array(24).fill(8) },
  bots: { now: 10, visits: 200, usualShare: 0.05 },
};
const split: SegRow[] = [
  { dim: 'all', value: '', now: 30, base: 2800 },
  { dim: 'page', value: 'shop.test/', now: 20, base: 1400 },
  { dim: 'page', value: 'shop.test/guide', now: 10, base: 1400 },
];

function night(google: ReturnType<typeof googleSeries>): NightData {
  const start = (d: string) => Date.parse(`${d}T00:00:00Z`);
  return {
    day: JUDGED,
    googleDay: GOOGLE_DAY,
    series: google ? [google] : [],
    lastYear: {},
    seriesQuery: { sql: 'SELECT …', params: {} },
    guard: async () => normalGuard,
    split: async () => ({ rows: split, query: { sql: 'SELECT split', params: {} } }),
    deploys: async () => [] as DeployFact[],
    updates: async () => [],
    bounds: (d) => ({ dayStart: start(d), dayEnd: start(d) + DAY }),
  };
}

/** 150 final days of about 100 clicks from Google, then the judged day as Google gives it. */
function googleRows(last: { n: number; fin: number }) {
  const r = rng(11);
  const D = days(150, GOOGLE_DAY);
  return D.map((d, i) => (i === D.length - 1 ? { d, ...last } : { d, n: nb(100, 60, r), fin: 1 }));
}

describe('a day Google is still counting never makes a drop or a verdict', () => {
  test('half-counted at 30 clicks: not judged; once final at its real 100: no drop', async () => {
    const fresh = googleSeries(googleRows({ n: 30, fin: 0 }), '2026-07-01', GOOGLE_DAY);
    expect(fresh).toBeNull();
    expect((await think(night(fresh))).fired).toBe(0);
    const settled = googleSeries(googleRows({ n: 100, fin: 1 }), '2026-07-01', GOOGLE_DAY);
    expect(settled?.values.at(-1)).toBe(100);
    expect((await think(night(settled))).fired).toBe(0);
  });

  test('first read high at 170, revised down to 100 once final: no rise is ever claimed', async () => {
    expect(googleSeries(googleRows({ n: 170, fin: 0 }), '2026-07-01', GOOGLE_DAY)).toBeNull();
    expect((await think(night(googleSeries(googleRows({ n: 100, fin: 1 }), '2026-07-01', GOOGLE_DAY)))).fired).toBe(0);
  });

  test('the same numbers taken as final would have been judged: the old code made these verdicts', async () => {
    // The old read had no mark, so every row counted as final, and a day "was in" once it had a row.
    const drop = await think(night(googleSeries(googleRows({ n: 30, fin: 1 }), '2026-07-01', GOOGLE_DAY)));
    expect(drop.findings.map((f) => f.id)).toEqual([`google-down-${GOOGLE_DAY}`]);
    const rise = await think(night(googleSeries(googleRows({ n: 170, fin: 1 }), '2026-07-01', GOOGLE_DAY)));
    expect(rise.findings.map((f) => f.id)).toEqual([`google-up-${GOOGLE_DAY}`]);
  });

  test('a release result compares only final days, the same number on each side', () => {
    const since = Date.parse('2026-12-10T15:00:00Z');
    // 7 days have passed, but Google has called only up to the 14th final: 5 days each side, never the fresh
    // 15th and 16th.
    expect(searchSides(since, 7, '2026-12-14')).toEqual({
      before: ['2026-12-05', '2026-12-10'],
      after: ['2026-12-10', '2026-12-15'],
      days: 5,
    });
    // All final: the whole 7 days, as before.
    expect(searchSides(since, 7, '2026-12-20')).toEqual({
      before: ['2026-12-03', '2026-12-10'],
      after: ['2026-12-10', '2026-12-17'],
      days: 7,
    });
    // No final day after the moment yet: nothing to compare.
    expect(searchSides(since, 7, '2026-12-08').days).toBe(0);
    expect(searchSides(since, 7, null).days).toBe(0);
  });

  test('so a fresh day revised later can never move a release result', () => {
    // Google's days as a table: final ones at 100 clicks, the two fresh ones half-counted at 50.
    const clicks = new Map(
      days(40, '2026-12-16').map((d) => [d, { n: d > '2026-12-14' ? 50 : 100, final: d <= '2026-12-14' }]),
    );
    const sum = ([from, to]: [string, string]) =>
      [...clicks].filter(([d, v]) => v.final && d >= from && d < to).reduce((a, [, v]) => a + v.n, 0);
    const g = searchSides(Date.parse('2026-12-10T15:00:00Z'), 7, '2026-12-14');
    expect([sum(g.before), sum(g.after)]).toEqual([500, 500]);
    // The old windows: 7 days each side, the after side ending on two half-counted days: a 14% "drop" that
    // isn't there.
    const old = (from: string, to: string) =>
      [...clicks].filter(([d]) => d >= from && d < to).reduce((a, [, v]) => a + v.n, 0);
    expect([old('2026-12-03', '2026-12-10'), old('2026-12-10', '2026-12-17')]).toEqual([700, 600]);
  });
});

// "yesterday will probably end near…"

describe('how old a read is', () => {
  test("counted in whole days from the end of Google's day in Los Angeles", () => {
    // 20 Dec ends at 08:00 UTC on the 21st (Los Angeles is 8 hours behind in December).
    expect(ageOf('2026-12-20', Date.parse('2026-12-21T07:00:00Z'))).toBe(-1);
    expect(ageOf('2026-12-20', Date.parse('2026-12-21T10:00:00Z'))).toBe(0);
    expect(ageOf('2026-12-20', Date.parse('2026-12-22T09:00:00Z'))).toBe(1);
    // In July it is 7 hours behind.
    expect(ageOf('2026-07-20', Date.parse('2026-07-21T07:30:00Z'))).toBe(0);
  });
});

describe("a read's stamp", () => {
  // Found by google-check on GitHub: after one site was read at a later time, every read of another site was
  // stamped with that later time, so its days looked days older than they were and no forecast could be made.
  test('is when this site was read, whatever another site was read at', () => {
    const t = Date.parse('2026-12-21T12:00:00Z');
    expect(readStamp('stamp-a', t + 4 * 86_400_000)).toBe(t + 4 * 86_400_000);
    expect(readStamp('stamp-b', t)).toBe(t);
    expect(ageOf('2026-12-20', readStamp('stamp-b', t + 86_400_000))).toBe(1);
  });
  test('two reads of one site in the same millisecond still differ, and never go back', () => {
    const t = Date.parse('2026-12-21T12:00:00Z');
    const a = readStamp('stamp-c', t);
    expect([a, readStamp('stamp-c', t), readStamp('stamp-c', t - 5)]).toEqual([t, t + 1, t + 2]);
  });
});

describe('the band', () => {
  // Seen at 19 clicks, so a growth of g means a final of 20g − 1.
  const pairs = (growth: number[]): Pair[] =>
    growth.map((g, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      seen: 19,
      final: Math.round(20 * g) - 1,
    }));

  test(`nothing at all until ${MIN_PAIRS} pairs: no made-up number`, () => {
    const g = Array.from({ length: MIN_PAIRS }, (_, i) => 1.2 + i * 0.05);
    expect(band(pairs(g.slice(1)), 40)).toBeNull();
    expect(band(pairs(g), 40)).not.toBeNull();
  });

  test('with 14 pairs: the smallest and largest growth, the middle in between', () => {
    const g = [1.3, 1.1, 1.5, 1.2, 1.4, 1.25, 1.35, 1.15, 1.45, 1.3, 1.2, 1.4, 1.6, 1.0];
    // seen 40 clicks: (40 + 1) × growth − 1
    expect(band(pairs(g), 40)).toEqual({ likely: 52, low: 40, high: 65, pairs: 14 });
  });

  test('with 19 pairs: the 2nd smallest and 18th smallest (the 80% band, not the widest)', () => {
    const g = Array.from({ length: 19 }, (_, i) => 1 + i / 20);
    const b = band(pairs(g), 9)!;
    // growth 1.05 and 1.85 at (9 + 1) − 1
    expect([b.low, b.high, b.pairs]).toEqual([9, 18, 19]);
  });

  test('only reads made while the day was still counting, at the same age, before the day, and its newest such read', () => {
    const at = (date: string, hoursAfter: number) => Date.parse(`${date}T08:00:00Z`) + DAY + hoursAfter * 3_600_000;
    const reads: DayRead[] = [
      { date: '2026-12-01', at: at('2026-12-01', 2), final: false, clicks: 5 },
      { date: '2026-12-01', at: at('2026-12-01', 6), final: false, clicks: 7 },
      { date: '2026-12-01', at: at('2026-12-01', 30), final: false, clicks: 9 },
      { date: '2026-12-01', at: at('2026-12-01', 60), final: true, clicks: 10 },
      { date: '2026-12-02', at: at('2026-12-02', 3), final: true, clicks: 12 },
      { date: '2026-12-03', at: at('2026-12-03', 3), final: false, clicks: 4 },
      { date: '2026-12-05', at: at('2026-12-05', 3), final: false, clicks: 1 },
    ];
    const finals = new Map([
      ['2026-12-01', 10],
      ['2026-12-02', 12],
      ['2026-12-05', 2],
    ]);
    // Dec 2 was already final at that read, Dec 3 has no final number yet, Dec 5 is not before the day asked
    // about.
    expect(pairsAt(reads, finals, 0, '2026-12-05')).toEqual([{ date: '2026-12-01', seen: 7, final: 10 }]);
    expect(pairsAt(reads, finals, 1, '2026-12-05')).toEqual([{ date: '2026-12-01', seen: 9, final: 10 }]);
  });

  test("the site's own check: how often the band held on its past days", () => {
    const g = Array.from({ length: 30 }, (_, i) => 1.2 + ((i * 7) % 10) / 50);
    const p = pairs(g);
    const b = backtest(p);
    expect(b.of).toBe(30 - MIN_PAIRS);
    expect(b.inside).toBeGreaterThanOrEqual(Math.floor(0.8 * b.of));
    expect(
      likelyEnd({ date: '2026-12-20', at: Date.parse('2026-12-21T12:00:00Z'), clicks: 40 }, [], new Map()),
    ).toBeNull();
  });
});

/**
 * The replay: made-up sites whose day Google first shows us part-counted, then final. Google's real delays
 * are not published; here the share of a day's clicks already counted at the first read is about 70% (between
 * roughly 50% and 85%), moves from day to day, and drifts over the months. A band that is right about 80% of
 * the time catches about 80% of the final days, whatever the shape.
 */
function replay(perDay: number, sites: number, length: number, seed: number) {
  const r = rng(seed);
  const z = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  let inside = 0;
  let of = 0;
  let width = 0;
  let pairsSeen = 0;
  for (let s = 0; s < sites; s++) {
    const past: Pair[] = [];
    for (let t = 0; t < length; t++) {
      const final = nb(perDay, 30, r);
      const share = 1 / (1 + Math.exp(-(0.85 + 0.25 * Math.sin((2 * Math.PI * (t + s * 13)) / 120) + 0.45 * z())));
      let seen = 0;
      for (let i = 0; i < final; i++) if (r() < share) seen++;
      const b = band(past, seen);
      if (b) {
        of++;
        width += b.high - b.low;
        if (final >= b.low && final <= b.high) inside++;
      }
      past.push({ date: `d${t}`, seen, final });
      pairsSeen++;
    }
  }
  return { inside, of, share: inside / of, width: width / of, pairsSeen };
}

describe('the replay (seeded made-up sites, first reads and final numbers)', () => {
  const rows: string[] = [];
  for (const perDay of [20, 50, 400]) {
    test(`${perDay} clicks a day: the 80% band catches about 80% of final days`, () => {
      const m = replay(perDay, 100, 150, perDay);
      rows.push(
        `${perDay} clicks a day: ${m.inside} of ${m.of} final days inside the band (${(m.share * 100).toFixed(1)}%), from ${m.pairsSeen} pairs, band ${m.width.toFixed(1)} clicks wide on average`,
      );
      expect(m.share).toBeGreaterThanOrEqual(0.78);
      expect(m.share).toBeLessThanOrEqual(0.9);
    });
  }
  test('summary', () => {
    console.log(`\nNowcast replay\n  ${rows.join('\n  ')}`);
    expect(rows.length).toBe(3);
  });
});

describe('revised days, like official statistics', () => {
  const read = (date: string, at: number, final: boolean, clicks: number) => ({ date, at, final, clicks });

  test('a day Google changed after calling it final: what it said first, what it says now, and when', () => {
    const r = revisedDays([
      read('2026-12-10', 1, false, 30),
      read('2026-12-10', 2, true, 41),
      read('2026-12-10', 3, true, 41),
      read('2026-12-10', 4, true, 52),
    ]);
    expect(r).toEqual([{ date: '2026-12-10', was: 41, now: 52, at: 4 }]);
  });

  test('growing while still counting is not a revision, nor is being called final at a new number', () => {
    expect(
      revisedDays([
        read('2026-12-11', 1, false, 30),
        read('2026-12-11', 2, false, 38),
        read('2026-12-11', 3, true, 44),
      ]),
    ).toEqual([]);
  });

  test('reads in any order; newest day first; a day changed and changed back is not revised', () => {
    const r = revisedDays([
      read('2026-12-09', 5, true, 9),
      read('2026-12-12', 2, true, 7),
      read('2026-12-09', 1, true, 8),
      read('2026-12-12', 9, true, 7),
      read('2026-12-12', 4, true, 8),
    ]);
    expect(r).toEqual([{ date: '2026-12-09', was: 8, now: 9, at: 5 }]);
  });
});
