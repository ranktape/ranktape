import { describe, expect, test } from 'bun:test';
import {
  GROUPS,
  PLANTS,
  nightCost,
  noChange,
  planted,
  rng,
  sitesOf,
  spikeBench,
  spikeRun,
  type NoChange,
  type Planted,
  type SpikeBench,
} from './bench';
import {
  BUDGET,
  MIN_HISTORY,
  Z_ALARM,
  budgetAt,
  calibration,
  detectAt,
  expectAt,
  scored,
  stab,
  weekdayOf,
} from './detect';

/**
 * The replay benchmark (bench.ts): 300 seeded made-up sites, 124 days judged on each.
 *  1. Nothing planted: every alarm is a false alarm. Counted per site per month for the brain (all four series) and
 *     for the old fixed rule (alerts.ts traffic_spike: 15 minutes ≥ 3× the same 15 minutes' 7-day average and ≥ 20),
 *     replayed every 5 minutes on made-up 5-minute counts, as it really runs.
 *  2. A change planted on one day: does each find it, the right way round?
 * Made-up traffic has no Hacker News hours inside a day, so the old rule's false alarms here are a floor, not
 * its real rate. These are numbers for the method; the same replay on real sites' history is the next
 * measurement.
 */

const START = Date.UTC(2026, 0, 5);
const DAYS = Array.from({ length: 120 }, (_, i) => new Date(START + i * 86_400_000).toISOString().slice(0, 10));
const WD = DAYS.map(weekdayOf);

describe('the baseline', () => {
  test('a steady weekday pattern is learned: a normal Monday is expected at Monday’s level, not the week’s', () => {
    const values = DAYS.slice(0, 60).map((_, i) => (WD[i] === 1 ? 100 : 50));
    const e = expectAt(values, WD, 56)!;
    expect(WD[56]).toBe(1);
    expect(Math.round(e.expected)).toBe(100);
    expect(Math.abs(e.z)).toBeLessThan(0.1);
  });

  test('too little history says nothing', () => {
    const values = DAYS.slice(0, 30).map(() => 10);
    expect(expectAt(values, WD, MIN_HISTORY - 1)).toBeNull();
    expect(expectAt(values, WD, MIN_HISTORY)).not.toBeNull();
  });

  test('the band is never narrower than chance: a perfectly flat history still allows Poisson noise', () => {
    const values = DAYS.slice(0, 60).map(() => 100);
    const e = expectAt(values, WD, 57)!;
    expect([e.scale, e.k]).toEqual([1, Infinity]);
    // 100 ± two spreads of chance on the square-root scale: about 81 to 121
    expect([Math.round(e.low), Math.round(e.high)]).toEqual([81, 121]);
    expect(stab(100)).toBeCloseTo(20.04, 2);
  });

  test('a site whose days swing more than chance gets a wider band', () => {
    const calm = DAYS.slice(0, 60).map((_, i) => 100 + ((i * 7) % 11) - 5);
    const wild = DAYS.slice(0, 60).map((_, i) => 100 + (((i * 7) % 11) - 5) * 8);
    const a = expectAt(calm, WD, 57)!;
    const b = expectAt(wild, WD, 57)!;
    expect(b.high - b.low).toBeGreaterThan(2 * (a.high - a.low));
    expect(b.k).toBeLessThan(100);
  });

  test('calibration widens when replayed days stray more than chance would, and never narrows', () => {
    expect(calibration(Array.from({ length: 100 }, (_, i) => ((i % 10) - 4.5) / 3))).toBe(1);
    expect(calibration(Array.from({ length: 100 }, (_, i) => ((i % 10) - 4.5) * 2))).toBeGreaterThan(2);
    expect(calibration([9, 9, 9])).toBe(1);
  });

  test('the alarm budget raises the bar for a site whose replay would have alarmed too often', () => {
    // Four series, each with a modest jump every 25 days on its own day: each alone looks like rare noise,
    // but together they would have reached the owner about 5 times a month, over the budget of 2.
    const days = Array.from({ length: 200 }, (_, i) => new Date(START + i * 86_400_000).toISOString().slice(0, 10));
    const xs = (['visits', 'google', 'ai', 'sales'] as const).map((metric, j) =>
      scored({ metric, days, values: days.map((_, i) => ((i + 6 * j) % 25 === 0 ? 170 : 100 + ((i * 7) % 11) - 5)) }),
    );
    const at = (bar?: number) =>
      budgetAt(
        xs.map((x) => ({ x, t: 199 })),
        bar,
      );
    expect(at(99).perMonth).toBe(0);
    const plain = xs.reduce(
      (n, x) => n + x.ex.slice(79, 199).filter((e, i) => e && detectAt(x, 79 + i, Z_ALARM)?.fired).length,
      0,
    );
    expect(plain / 4).toBeGreaterThan(BUDGET);
    const b = at();
    expect(b.bar).toBeGreaterThan(Z_ALARM);
    expect(b.perMonth).toBeLessThanOrEqual(BUDGET);
  });
});

describe('the replay benchmark (seeded, 300 made-up sites, 124 days each)', () => {
  let none: NoChange;
  let found: Planted;
  const rows: string[] = [];

  test('with nothing planted, the brain raises at most 1 false alarm per site per month', () => {
    none = noChange();
    rows.push(
      `false alarms per site per month, brain (visits, Google, AI, sales): ${none.brain}`,
      `false alarms per site per month, old rule every 5 minutes (visits only): ${none.old15}`,
      `false alarms per site per month, old rule on whole days (visits only): ${none.oldDaily}`,
      `site-days where the alarm budget raised the bar: ${none.barsUp} of ${none.siteDays}`,
    );
    expect(none.brain).toBeLessThanOrEqual(1);
  }, 120_000);

  test('planted changes are found the right way round, and the drops the old rule never sees', () => {
    found = planted();
    rows.push(`found (${GROUPS.join(' / ')}):`);
    for (const p of PLANTS)
      rows.push(
        `  ${p.name}: brain ${Object.values(found.byGroup[p.name]!).join(' / ')} · old rule ${Object.values(found.old[p.name]!).join(' / ')}`,
      );
    const calm = GROUPS[0];
    const normal = GROUPS[1];
    // Where a day's change stands clear of chance, the brain must find it.
    expect(found.byGroup['visits ×3 for a day']![calm]).toBeGreaterThanOrEqual(95);
    expect(found.byGroup['visits ×2 for a day']![calm]).toBeGreaterThanOrEqual(80);
    expect(found.byGroup['visits halved for a day']![calm]).toBeGreaterThanOrEqual(70);
    for (const g of GROUPS.slice(0, 3))
      expect(found.byGroup['visits gone for a day (tracking broke)']![g]).toBeGreaterThanOrEqual(95);
    expect(found.byGroup['visits ×2 for a day']![normal]).toBeGreaterThan(found.old['visits ×2 for a day']![normal]!);
    // The old rule only looks for jumps: no drop can make it fire.
    for (const g of GROUPS) expect(found.old['visits halved for a day']![g]).toBe(0);
  }, 120_000);

  test('one site’s night costs milliseconds (four series, 120 days replayed)', () => {
    const ms = nightCost();
    rows.push(`time for one site's night: ${ms.toFixed(2)} ms`);
    console.log(`\nReplay benchmark, bar ${Z_ALARM}\n  ${rows.join('\n  ')}`);
    expect(ms).toBeLessThan(50);
  });
});

/**
 * The traffic alert (alerts/spike.ts), replayed every 5 minutes with its 3-hour quiet time on the same
 * made-up 5-minute counts as the old rule: 100 sites at 20 visits a day and 100 at 50, each with the world's
 * weekday patterns, trends and lumpy days, 90 days of history then 210 days judged. Nothing planted: every
 * alarm is false. Then one burst per site at a random 5-minute step, day or night: found means an alarm in
 * the 15 minutes from its start.
 */
describe('the traffic alert, replayed every 5 minutes (sites at 20 and at 50 visits a day)', () => {
  const rows: string[] = [];
  const runs: SpikeBench[] = [];
  for (const size of [20, 50]) {
    test(`${size} a day: at most 1 false alarm per site a month, and a burst found within 15 minutes`, () => {
      const b = spikeBench(size);
      runs.push(b);
      rows.push(
        `${size} visits a day, ${b.sites} sites: false alarms per site per month, learned line ${b.learned} · old rule ${b.old} (sites over 1 a month in this replay: ${b.over})`,
        ...b.found.map(
          (f) => `  ${f.burst} (${f.visits}): found within 15 minutes, learned line ${f.learned}% · old rule ${f.old}%`,
        ),
      );
      expect(b.learned).toBeLessThanOrEqual(1);
      // Half a day's visits in 15 minutes is a spike on any site: it must reach the owner while it's
      // happening.
      expect(b.found[0]!.learned).toBeGreaterThanOrEqual(95);
    }, 60_000);
  }

  test("the replay's line is the alert's own: checked against spike.ts on the same days", () => {
    const r = rng(11);
    let verified = 0;
    for (const size of [20, 50, 3000])
      for (const s of sitesOf(size, 2, 5)) verified += spikeRun(s, r, 90, 300, undefined, true).verified;
    expect(verified).toBeGreaterThan(50);
    console.log(`\nTraffic alert replay\n  ${rows.join('\n  ')}`);
    expect(runs.length).toBe(2);
  }, 60_000);
});
