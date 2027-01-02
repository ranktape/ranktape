import { describe, expect, test } from 'bun:test';
import { NORMAL_MIN, NORMAL_PAST, judge, normalRange, pulseValue, quantileOf, type PulseTotals } from './normal';

describe('the normal range', () => {
  test('a hand-computed case: the middle 90% of 28 past Tuesdays', () => {
    // 28 past Tuesdays: 10, 11, ..., 37 (shuffled, so the order they came in can't matter).
    const past = [
      23, 10, 37, 15, 31, 12, 28, 19, 34, 11, 26, 20, 36, 14, 29, 17, 33, 21, 13, 30, 25, 16, 35, 22, 18, 32, 24, 27,
    ];
    expect(past.length).toBe(NORMAL_PAST);
    // By hand: 5th percentile sits at (28 - 1) × 0.05 = 1.35 places from the smallest, between 11 and 12: 11
    // + 0.35 = 11.35. 95th at 27 × 0.95 = 25.65 places, between 35 and 36: 35 + 0.65 = 35.65.
    const r = normalRange(past)!;
    expect(r.low).toBeCloseTo(11.35, 10);
    expect(r.high).toBeCloseTo(35.65, 10);
    // 36 is above the band: higher than 26 Tuesdays, below one (37).
    expect(judge(36, past, r)).toEqual({ word: 'high', below: 26, above: 1 });
    expect(judge(11, past, r)).toEqual({ word: 'low', below: 1, above: 26 });
    expect(judge(24, past, r)).toEqual({ word: 'usual', below: 14, above: 13 });
    // On the edge counts as usual.
    expect(judge(35.65, past, r).word).toBe('usual');
  });

  test('quantiles interpolate like R type 7 and numpy (checked against their documented definition)', () => {
    // numpy.percentile([1, 2, 3, 4], 25) = 1.75; [1, 2, 3, 4], 50 = 2.5; one value is itself.
    expect(quantileOf([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantileOf([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantileOf([7], 0.95)).toBe(7);
    expect(quantileOf([], 0.5)).toBe(0);
  });

  test('one wild day in the past does not move the band (it is robust, unlike mean ± 2 sd)', () => {
    const quiet = Array.from({ length: 28 }, (_, i) => 40 + (i % 7));
    const launch = [...quiet.slice(0, 27), 2000];
    expect(normalRange(launch)).toEqual(normalRange(quiet));
    const mean = launch.reduce((a, b) => a + b, 0) / launch.length;
    const sd = Math.sqrt(launch.reduce((a, b) => a + (b - mean) ** 2, 0) / (launch.length - 1));
    expect(mean + 2 * sd).toBeGreaterThan(700);
    expect(normalRange(launch)!.high).toBeLessThan(47);
  });

  test('too new to tell: under 14 comparable periods there is no band, and no high or low', () => {
    const thirteen = Array.from({ length: NORMAL_MIN - 1 }, (_, i) => i);
    expect(normalRange(thirteen)).toBeNull();
    expect(judge(1000, thirteen)).toEqual({ word: 'new', below: 13, above: 0 });
    expect(normalRange([...thirteen, 5])).not.toBeNull();
    expect(judge(1000, [...thirteen, 5]).word).toBe('high');
  });

  test('a period with no value yet says nothing', () => {
    const past = Array.from({ length: 20 }, () => 3);
    expect(judge(null, past).word).toBe('none');
    expect(judge(Number.NaN, past).word).toBe('none');
  });

  test('a site with the same number every week: only a different one is high or low', () => {
    const zeros = Array.from({ length: 28 }, () => 0);
    expect(judge(0, zeros).word).toBe('usual');
    expect(judge(1, zeros).word).toBe('high');
  });

  test('how often an ordinary period is called high or low by chance alone (Measured)', () => {
    // Made-up Poisson days around 30 visits, 29 at a time: is the 29th outside the band of the first 28?
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const poisson = (mean: number) => {
      const l = Math.exp(-mean);
      let k = 0;
      let p = 1;
      do {
        k++;
        p *= rand();
      } while (p > l);
      return k - 1;
    };
    let outside = 0;
    const runs = 20_000;
    for (let i = 0; i < runs; i++) {
      const past = Array.from({ length: NORMAL_PAST }, () => poisson(30));
      if (judge(poisson(30), past).word !== 'usual') outside++;
    }
    const share = outside / runs;
    // Order statistics say about 2 × (2.35 / 29) ≈ 16% for continuous numbers; ties on whole counts make it a
    // little less.
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.18);
    console.log(`ordinary periods called high or low: ${(share * 100).toFixed(1)}% (1 in ${(1 / share).toFixed(1)})`);
  });
});

describe('the pulse numbers, from a period’s totals', () => {
  const t: PulseTotals = {
    visitors: 40,
    sessions: 50,
    pageviews: 123,
    revenue: 90,
    conversion_rate: 5,
    goal_conversion_rate: 10,
    revenue_per_visitor: 2.25,
    bounce_rate: 41.2,
    avg_engaged_s: 63,
  };
  test('counts and money as they are', () => {
    expect(pulseValue(t, 'visitors')).toBe(40);
    expect(pulseValue(t, 'sessions')).toBe(50);
    expect(pulseValue(t, 'revenue')).toBe(90);
  });
  test('pages a visit rounds like the number on Home', () => {
    expect(pulseValue(t, 'pages_per_visit')).toBe(2.5);
  });
  test('a share or an average of nobody is no value, not zero', () => {
    const empty = {
      ...t,
      visitors: 0,
      sessions: 0,
      pageviews: 0,
      conversion_rate: 0,
      goal_conversion_rate: 0,
      revenue_per_visitor: 0,
      bounce_rate: 0,
      avg_engaged_s: 0,
    };
    for (const m of [
      'conversion_rate',
      'goal_conversion_rate',
      'revenue_per_visitor',
      'bounce_rate',
      'avg_engaged_s',
      'pages_per_visit',
    ] as const)
      expect(pulseValue(empty, m)).toBeNull();
    expect(pulseValue(empty, 'visitors')).toBe(0);
    // Money can come with no visit in the dates (a renewal by webhook): it still counts.
    expect(pulseValue(empty, 'revenue')).toBe(90);
  });
});
