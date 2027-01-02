import { describe, expect, test } from 'bun:test';
import { FIRST_LOOK, LAST_LOOK, MIN_QUIET, line, proofEngine } from './proof';
import { simulate, type SimOptions } from './proof.sim';

/** The engine on one simulated site, its whole site or its touched pages against the rest. */
function run(o: SimOptions) {
  const site = simulate(o);
  return o.share
    ? proofEngine({ a: site.touched, b: site.rest }).prove(site.release)
    : proofEngine({ a: site.total }).prove(site.release);
}

/** Share of `sites` simulated sites where the daily looks crossed the line (the right way, for a real change). */
function rate(sites: number, o: Omit<SimOptions, 'seed'>, seed: number): number {
  let hit = 0;
  for (let s = 0; s < sites; s++) {
    const p = run({ ...o, seed: seed + s });
    if (p.crossed && (!o.lift || p.crossed.dir === Math.sign(o.lift))) hit++;
  }
  return hit / sites;
}

const LEVELS = [20, 50, 200] as const;
const pctOf = (x: number) => `${(x * 100).toFixed(1)}%`;

describe('the line', () => {
  test('fewer quiet windows put the line further out', () => {
    expect(line(MIN_QUIET)).toBeCloseTo(4.7, 1);
    expect(line(126)).toBeCloseTo(3.43, 2);
    expect(line(308)).toBeCloseTo(3.02, 2);
    expect(line(28)).toBeGreaterThan(line(126));
  });

  test('one look a day from day 7 to day 28, each with its own quiet windows', () => {
    const p = run({ seed: 1, level: 50, history: 182 });
    expect(p.looks.map((l) => l.day)).toEqual(
      Array.from({ length: LAST_LOOK - FIRST_LOOK + 1 }, (_, i) => FIRST_LOOK + i),
    );
    // A pretend release on every quiet day of the last 182 whose days all fall before the real one.
    expect(p.looks[0]!.quiet).toBe(182 - 28 - 7);
    expect(p.looks.at(-1)!.quiet).toBe(182 - 28 - 28);
    // Later looks have fewer quiet windows behind them, so their line sits further out.
    expect(p.looks.at(-1)!.line).toBeGreaterThan(p.looks[0]!.line);
    // No look is ever so sure that a blip of a few percent counts.
    for (const l of p.looks) expect(l.smallest).toBeGreaterThan(0.05);
  });

  test('the first look past the line is the answer: a rise that fades later is still the rise it was', () => {
    // A steady site, then visits double for ten days after the release, then fall back.
    const a = Array.from(
      { length: 240 },
      (_, i) => (i > 200 && i <= 210 ? 200 : 100) + [0, 3, -2, 4, -3, 1, -1][i % 7]!,
    );
    const p = proofEngine({ a }).prove(200);
    expect(p.crossed).toMatchObject({ day: 7, dir: 1 });
    // By day 28 the number itself is back near nothing, but the answer stays.
    expect(Math.abs(p.looks.at(-1)!.estimate)).toBeLessThan(0.1);
  });

  test('another release inside a quiet window keeps that window out, while enough others are left', () => {
    const site = simulate({ seed: 9, level: 50, history: 182 });
    const engine = proofEngine({ a: site.total });
    const plain = engine.prove(site.release);
    const other = engine.prove(site.release, { others: [site.release - 60] });
    expect(other.looks[0]!.quiet).toBe(plain.looks[0]!.quiet - (28 + 7 + 1));
  });
});

describe('false alarms (Measured on simulated sites, proof.sim.ts)', () => {
  test('daily looks at the pages it changed against the rest: at most 1 in 20 releases that changed nothing is called', () => {
    const rates = LEVELS.map((level) => rate(150, { level, history: 182, share: 0.3 }, 9_100_000 + level * 1000));
    console.log('false alarms, touched pages against the rest (20 / 50 / 200 a day):', rates.map(pctOf).join(' / '));
    for (const r of rates) expect(r).toBeLessThanOrEqual(0.05);
  }, 120_000);

  test('with a Google-style jump near the release: measured, and the untouched pages keep it down', () => {
    // A lasting move of N(0, 15%) that lands from 30 days before to 28 days after the release. The site's own
    // past can't tell that from the release (that is why a verdict names Google's updates); its other pages
    // can.
    const past = LEVELS.map((level) => rate(150, { level, history: 182, shock: true }, 9_200_000 + level * 1000));
    const pages = LEVELS.map((level) =>
      rate(150, { level, history: 182, shock: true, share: 0.3 }, 9_300_000 + level * 1000),
    );
    console.log(
      'false alarms with a Google-style jump, whole site:',
      past.map(pctOf).join(' / '),
      '· touched pages against the rest:',
      pages.map(pctOf).join(' / '),
    );
    for (const r of pages) expect(r).toBeLessThanOrEqual(0.05);
    for (const r of past) expect(r).toBeLessThanOrEqual(0.1);
  }, 120_000);
});

describe('power: which change gets caught (Measured on simulated sites, 100 each)', () => {
  test('a table by size of change and visits a day', () => {
    const table: Record<string, Record<string, number>> = {};
    for (const share of [0, 0.3]) {
      for (const lift of [0.2, 0.5, 1]) {
        const row = `${share ? 'pages' : 'site'} +${lift * 100}%`;
        table[row] = {};
        for (const level of LEVELS)
          table[row]![`${level}/day`] = rate(
            100,
            { level, history: 182, lift, share },
            9_400_000 + level * 1000 + lift * 100 + share * 10,
          );
      }
    }
    console.log('caught within 28 days (whole site; or the touched pages, 30% of visits, against the rest):');
    console.table(
      Object.fromEntries(
        Object.entries(table).map(([k, v]) => [
          k,
          Object.fromEntries(Object.entries(v).map(([l, x]) => [l, pctOf(x)])),
        ]),
      ),
    );
    for (const level of LEVELS) {
      const at = (row: string) => table[row]![`${level}/day`]!;
      // Bigger changes are caught more often, at every traffic level.
      expect(at('site +20%')).toBeLessThanOrEqual(at('site +50%'));
      expect(at('site +50%')).toBeLessThanOrEqual(at('site +100%'));
      expect(at('pages +20%')).toBeLessThanOrEqual(at('pages +50%'));
      expect(at('pages +50%')).toBeLessThanOrEqual(at('pages +100%'));
      // A doubling of the whole site is almost always caught; half as much again, more often than not.
      expect(at('site +100%')).toBeGreaterThanOrEqual(0.9);
      expect(at('site +50%')).toBeGreaterThanOrEqual(0.5);
      // A fifth more is mostly too small to tell at these levels: the honest answer, not a bug.
      expect(at('site +20%')).toBeLessThan(0.5);
    }
    // More visits, more caught.
    expect(table['pages +50%']!['200/day']!).toBeGreaterThan(table['pages +50%']!['20/day']!);
  }, 180_000);
});
