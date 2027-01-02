import { describe, expect, test } from 'bun:test';
import { byPath, chances, findHidden, learnWait } from './hidden';
import { madeUp as site } from './hidden-sim';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FROM = Date.parse('2026-11-01T00:00:00Z');

describe('hidden AI visits, on made-up sites where the truth is known', () => {
  const SITES = 200;
  test('nobody hidden: it finds some on fewer than 1 site in 20', () => {
    let wrong = 0;
    for (let seed = 1; seed <= SITES; seed++) if (findHidden(site({ seed, named: 200 })).state === 'found') wrong++;
    expect(wrong).toBeLessThan(SITES * 0.05);
  });

  test('nobody hidden, but a post takes off and people and AI both pour in: still fewer than 1 in 20', () => {
    let wrong = 0;
    for (let seed = 1; seed <= SITES; seed++)
      if (findHidden(site({ seed, named: 200, spike: 400 })).state === 'found') wrong++;
    expect(wrong).toBeLessThan(SITES * 0.05);
  });

  test('200 hidden, half with a read we saw: found nearly always, and the range holds the truth 9 times in 10', () => {
    let found = 0;
    let held = 0;
    let sum = 0;
    for (let seed = 1; seed <= SITES; seed++) {
      const r = findHidden(site({ seed, named: 300, hidden: 200 }));
      if (r.state !== 'found') continue;
      found++;
      expect(r.scaled).toBe(true);
      sum += r.estimate!.likely;
      if (r.estimate!.low <= 200 && r.estimate!.high >= 200) held++;
    }
    expect(found).toBeGreaterThan(SITES * 0.9);
    expect(held / found).toBeGreaterThanOrEqual(0.9);
    // Right on average, not only wide.
    expect(Math.abs(sum / found - 200)).toBeLessThan(20);
  });

  test('no visit names its AI: it only claims the ones it could pair, never more than there are', () => {
    const r = findHidden(site({ seed: 7, hidden: 240 }));
    expect(r.state).toBe('found');
    expect(r.scaled).toBe(false);
    expect(r.seenShare).toBeNull();
    expect(r.estimate!.likely).toBeGreaterThan(70);
    expect(r.estimate!.likely).toBeLessThan(175);
  });

  test('a timer: each day at 9:00 an AI reads the page and at 9:10 a newsletter goes out. The placebo moves too, so it says nothing', () => {
    const s = site({ seed: 3, direct: 300, reads: 60 });
    for (let d = 0; d < 30; d++) {
      s.reads.push({ path: '/guide', at: FROM + d * DAY + 9 * HOUR, app: 'ChatGPT' });
      for (let i = 0; i < 8; i++)
        s.direct.push({ path: '/guide', at: FROM + d * DAY + 9 * HOUR + (6 + i) * MIN, session: `t${d}-${i}` });
    }
    const r = findHidden(s);
    expect(r.state).toBe('unsure');
    expect(r.estimate).toBeNull();
    expect(r.visits).toEqual([]);
  });
});

describe('what it says when it cannot say', () => {
  test('no reads, too few days, too few reads', () => {
    const s = site({ seed: 1, hidden: 200 });
    expect(findHidden({ ...s, reads: [] }).state).toBe('no_reads');
    expect(findHidden({ ...s, from: s.to - 13 * DAY }).state).toBe('early');
    expect(findHidden({ ...s, reads: s.reads.slice(0, 19) }).state).toBe('early');
  });
});

describe('the parts', () => {
  test('one answer that opens a page twice in seconds is one read; another app is its own', () => {
    const at = FROM;
    const m = byPath([
      { path: '/a', at, app: 'ChatGPT' },
      { path: '/a', at: at + 3_000, app: 'ChatGPT' },
      { path: '/a', at: at + 4_000, app: 'Claude' },
      { path: '/a', at: at + 5_000, app: 'ChatGPT' },
      { path: '/a', at: at + 2 * MIN, app: 'ChatGPT' },
      { path: '/b', at: at + 3_000, app: 'ChatGPT' },
    ]);
    expect(m.get('/a')!.map((r) => r.app)).toEqual(['ChatGPT', 'Claude', 'ChatGPT']);
    expect(m.get('/b')!.length).toBe(1);
  });

  test('the wait is learned from visits that name their AI', () => {
    const s = site({ seed: 5, named: 400, paired: 0.8 });
    const wait = learnWait(byPath(s.reads), s.named, s.from, s.to);
    expect(wait).toBeLessThanOrEqual(15 * MIN);
    expect(learnWait(byPath(s.reads), [], s.from, s.to)).toBe(30 * MIN);
  });

  test('a longer wait is never likelier, and a bin with nobody extra is 0', () => {
    const c = chances({
      afterBins: [30, 10, 20, 10, 10, 10, 10, 10, 10, 10],
      beforeBins: [10, 8, 5, 10, 11, 10, 10, 10, 10, 12],
    });
    for (let i = 1; i < c.length; i++) expect(c[i]!).toBeLessThanOrEqual(c[i - 1]!);
    expect(c[0]).toBeCloseTo(2 / 3);
    expect(c.length).toBe(10);
    expect(c[9]).toBe(0);
  });

  test('each visit it names landed after a read of the same page, inside the wait, and is likelier than not', () => {
    const s = site({ seed: 11, named: 300, hidden: 250, direct: 600 });
    const r = findHidden(s);
    expect(r.state).toBe('found');
    expect(r.visits.length).toBeGreaterThan(5);
    let truly = 0;
    let promised = 0;
    for (const v of r.visits) {
      const landed = s.direct.find((d) => d.session === v.session)!;
      expect(s.reads.some((x) => x.path === v.path && landed.at > x.at && landed.at - x.at <= r.minutes * MIN)).toBe(
        true,
      );
      expect(v.chance).toBeGreaterThanOrEqual(0.5);
      if (v.session.startsWith('h')) truly++;
      promised += v.chance;
    }
    expect(Math.abs(truly - promised)).toBeLessThan(6);
  });
});
