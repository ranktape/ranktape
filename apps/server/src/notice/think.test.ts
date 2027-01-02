import { describe, expect, test } from 'bun:test';
import { nb, rng } from './bench';
import { weekdayOf, type SeriesIn } from './detect';
import type { SegRow } from './diagnose';
import type { DeployFact, GuardFacts } from './doubt';
import type { Facts } from './explain';
import { think, type NightData } from './think';
import { verify } from './verify';

/**
 * The whole night, Guard → Detect → Diagnose → Doubt → Explain → Verify, on made-up data in place of the
 * databases.
 */

const DAY = 86_400_000;
const JUDGED = '2026-12-22';
const days = (n: number, last = JUDGED) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.parse(`${last}T00:00:00Z`) - (n - 1 - i) * DAY).toISOString().slice(0, 10),
  );
const D = days(180);

/** About 200 visits a day, fewer at weekends, ordinary day-to-day swings; the judged day's value set by hand. */
function visits(last?: number, seed = 7): SeriesIn {
  const r = rng(seed);
  const values = D.map((d) => nb([0, 6].includes(weekdayOf(d)) ? 120 : 200, 60, r));
  if (last !== undefined) values[values.length - 1] = last;
  return { metric: 'visits', days: D, values };
}

const H = 3_600_000;
const normalGuard: GuardFacts = {
  dayOver: true,
  savesStuckMs: 0,
  lostRows: 0,
  googleIn: null,
  hours: { now: new Array(24).fill(8), usual: new Array(24).fill(8) },
  bots: { now: 10, visits: 200, usualShare: 0.05 },
};
/** The split for a drop to 90: Google lost 100 of its usual 110, everything else as usual. */
const googleDrop: SegRow[] = [
  { dim: 'all', value: '', now: 90, base: 5600 },
  { dim: 'source', value: 'Google', now: 10, base: 3080 },
  { dim: 'source', value: 'Direct', now: 80, base: 2520 },
  { dim: 'page', value: '/', now: 50, base: 3000 },
  { dim: 'page', value: '/pricing', now: 40, base: 2600 },
  { dim: 'country', value: 'FR', now: 30, base: 1800 },
];

function night(over: Partial<NightData> & { rows?: SegRow[] } = {}, reads = { guard: 0, split: 0 }): NightData {
  const start = (d: string) => Date.parse(`${d}T00:00:00Z`);
  return {
    day: JUDGED,
    googleDay: '2026-12-19',
    series: [visits()],
    lastYear: {},
    seriesQuery: { sql: 'SELECT …', params: {} },
    async guard() {
      reads.guard++;
      return normalGuard;
    },
    async split(_m, _d) {
      reads.split++;
      return { rows: over.rows ?? googleDrop, query: { sql: 'SELECT split', params: { day: JUDGED } } };
    },
    async deploys() {
      return [] as DeployFact[];
    },
    async updates() {
      return [];
    },
    bounds: (d) => ({ dayStart: start(d), dayEnd: start(d) + DAY }),
    ...over,
  };
}

describe('a quiet night', () => {
  test('nothing fired: nothing said, and nothing more read than the series', async () => {
    const reads = { guard: 0, split: 0 };
    const n = await think(night({}, reads));
    expect([n.fired, n.findings.length, reads.guard, reads.split]).toEqual([0, 0, 0, 0]);
  });
});

describe('a drop from Google', () => {
  test('noticed, split to Google, doubted, explained in checked words, with a receipt', async () => {
    const n = await think(night({ series: [visits(90)] }));
    expect(n.fired).toBe(1);
    expect(n.rejected).toBe(0);
    const f = n.findings[0]!;
    expect(f.id).toBe('visits-down-2026-12-22');
    // Google couldn't be checked (the stand-in): never "sure", and the tick says so.
    expect(f.level).toBe('likely');
    expect(f.insight.confidence).toBe('medium');
    expect(f.insight.checks?.find((c) => c.label === 'Couldn’t check Google updates')?.state).toBe('unknown');
    expect(f.insight.title).toMatch(/^Visits fell \d+% on Tuesday 22 Dec$/);
    expect(f.insight.detail).toContain('Most of it came from Google: ');
    expect(f.insight.subject).toEqual({ dim: 'source', value: 'Google' });
    expect(f.insight.action).toMatchObject({ view: 'overview', filters: { source: 'Google' } });
    expect(f.insight.band?.recent.length).toBe(28);
    expect(f.insight.band?.value).toBe(90);
    // The receipt holds the facts, the seven checks and both queries, and its words pass the check again.
    expect(f.receipt.checks.map((c) => c.id)).toEqual([
      'complete',
      'tracking',
      'bots',
      'google',
      'release',
      'one-page',
      'calendar',
    ]);
    expect(f.receipt.queries.map((q) => q.sql)).toEqual(['SELECT …', 'SELECT split']);
    expect(f.receipt.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      verify(
        [
          f.insight.short!,
          f.insight.title,
          f.insight.detail,
          f.insight.fix!,
          f.insight.stat!.value,
          f.insight.stat!.label,
        ],
        f.receipt.facts as Facts,
      ).ok,
    ).toBe(true);
  });

  test('the same night read twice gives the same receipt hash', async () => {
    const a = (await think(night({ series: [visits(90)] }))).findings[0]!.receipt.hash;
    const b = (await think(night({ series: [visits(90)] }))).findings[0]!.receipt.hash;
    expect(a).toBe(b);
  });

  test('a Google update rolling out makes it "not sure yet", and says why', async () => {
    const n = await think(
      night({
        series: [visits(90)],
        updates: async () => [
          {
            name: 'December 2026 core update',
            start: '2026-12-16',
            end: null,
            url: 'https://status.search.google.com/',
          },
        ],
      }),
    );
    const f = n.findings[0]!;
    expect(f.level).toBe('unsure');
    expect(
      f.insight.detail.startsWith(
        'I’m not sure yet: a Google update (December 2026 core update) was rolling out, so it may not be your site.',
      ),
    ).toBe(true);
  });
});

describe('a release that broke a page', () => {
  test('the drop sits on the page the release changed the evening before: "because" is earned', async () => {
    const rows: SegRow[] = [
      { dim: 'all', value: '', now: 90, base: 5600 },
      { dim: 'source', value: 'Google', now: 50, base: 3080 },
      { dim: 'source', value: 'Direct', now: 40, base: 2520 },
      { dim: 'page', value: '/pricing', now: 2, base: 2600 },
      { dim: 'page', value: '/', now: 88, base: 3000 },
      { dim: 'release', value: 'changed', now: 2, base: 2600 },
      { dim: 'release', value: 'other', now: 88, base: 3000 },
    ];
    const at = Date.parse(`${JUDGED}T00:00:00Z`) - 3 * H;
    const n = await think(
      night({
        series: [visits(90)],
        rows,
        deploys: async () => [{ at, sha: 'abc1234def', message: 'new pricing', page: '/pricing' }],
      }),
    );
    const f = n.findings[0]!;
    expect(f.level).toBe('cause');
    expect(f.insight.detail).toContain('It is probably because of your release on Monday 21 Dec (abc1234)');
    expect(f.insight.subject).toEqual({ dim: 'page', value: '/pricing' });
    expect(f.insight.fix).toBe('Look at what the release changed on /pricing, and put it back if it broke something.');
  });
});

describe('the Guard', () => {
  test('tracking stopped for the whole day: said as a data incident, the drop itself not judged', async () => {
    const n = await think(
      night({
        series: [visits(0)],
        guard: async () => ({ ...normalGuard, hours: { now: new Array(24).fill(0), usual: new Array(24).fill(8) } }),
      }),
    );
    expect(n.skipped).toEqual(['visits: No visits for 24 hours']);
    expect(n.findings.map((f) => [f.id, f.insight.title])).toEqual([
      ['tracking-2026-12-22', 'Tracking stopped on Tuesday 22 Dec'],
    ]);
  });

  test('a rise made of bot-like visits: said as such, not as a win', async () => {
    const n = await think(
      night({
        series: [visits(600)],
        guard: async () => ({ ...normalGuard, bots: { now: 400, visits: 600, usualShare: 0.05 } }),
      }),
    );
    expect(n.findings.map((f) => [f.id, f.insight.kind])).toEqual([['bots-2026-12-22', 'warning']]);
    expect(n.findings[0]!.insight.detail).toContain('400 visits opened one page and spent no time on it');
  });

  test('saves stuck: nothing said about the day', async () => {
    const n = await think(
      night({ series: [visits(90)], guard: async () => ({ ...normalGuard, savesStuckMs: 60_000 }) }),
    );
    expect([n.findings.length, n.skipped]).toEqual([0, ['visits: Visits are still waiting to be saved']]);
  });
});

describe('Google’s own day', () => {
  test('a series that doesn’t end on its judged day isn’t judged (Google’s numbers not in yet)', async () => {
    const g: SeriesIn = {
      metric: 'google',
      days: days(150, '2026-12-18'),
      values: days(150, '2026-12-18').map(() => 40),
    };
    const n = await think(night({ series: [visits(), g] }));
    expect(n.fired).toBe(0);
  });
});
