import { describe, expect, test } from 'bun:test';
import { simulate } from '../../apps/server/src/grow/proof.sim';
import { askEveryDay, askOne, dayOf, NEEDED, readDays } from './yours';

const NOW = Date.parse('2027-01-02T10:00:00Z');
const read = (text: string, name = 'visits.csv') => readDays(name, new Blob([text]), NOW);
const dates = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10));

describe('a day, as files write it', () => {
  test('the ways that say one day', () => {
    for (const s of [
      '2026-12-03',
      '20261203',
      '2026/12/03',
      '2026-12-03T00:00:00Z',
      '2026-12-03 00:00',
      'Dec 3, 2026',
      '3 Dec 2026',
    ])
      expect(dayOf(s)).toBe('2026-12-03');
  });
  test('what could be two days, or none, is none', () => {
    for (const s of ['03/12/2026', '2026-13-40', '2026-02-30', '1234', 'Direct', '', '202612031'])
      expect(dayOf(s)).toBeNull();
  });
});

describe('a file', () => {
  const ten = dates('2026-12-20', 10);
  test('any table with a date and a number; the column that means visits is taken', async () => {
    const d = await read(`Date,Bounce rate,Sessions\n${ten.map((x, i) => `${x},50,"1,00${i % 10}"`).join('\n')}\n`);
    expect(d).toEqual({ from: '2026-12-20', visits: ten.map((_, i) => 1000 + i), called: 'sessions' });
  });
  test('without a heading, and with the lines Google Analytics puts first', async () => {
    expect((await read(ten.map((x) => `${x},7`).join('\n'))).visits).toEqual(Array(10).fill(7));
    const ga = `# ----------\n# Traffic\n# Start date: 20261220\n# ----------\n\nDate,Active users\n${ten.map((x) => `${x.replaceAll('-', '')},5`).join('\n')}\n`;
    expect(await read(ga)).toEqual({ from: '2026-12-20', visits: Array(10).fill(5), called: 'active users' });
  });
  test("a day that is missing had no visits, lines of one day add up, and today isn't over", async () => {
    const d = await read('date,visits\n2026-12-30,3\n2026-12-30,4\n2027-01-01,5\n2027-01-02,1\n');
    expect(d.visits).toEqual([7, 0, 5]);
  });
  test("an export that would count people twice is refused with its tool's own steps", async () => {
    await expect(read('Date,Hostname,Visitors,Pageviews\n2026-12-30,Chrome,3,4\n')).rejects.toThrow(
      'tick no dimension',
    );
    expect((await read('date,visitors,visits\n2026-12-30,3,4\n')).visits).toEqual([4]);
  });
  test('one line a week or a month is refused, and so is a file without days', async () => {
    const weeks = Array.from({ length: 12 }, (_, i) => `${dates('2026-09-07', 84)[i * 7]},700`).join('\n');
    await expect(read(`date,visits\n${weeks}`)).rejects.toThrow('by day');
    await expect(read('source,visits\nGoogle,5\n')).rejects.toThrow('No day found');
  });
});

describe('the question on every day', () => {
  const site = (o: Parameters<typeof simulate>[0]) => ({
    from: '2025-01-01',
    visits: simulate(o).total,
    called: 'visits',
  });

  test('where nothing happened, ours says so on far fewer days than the others', () => {
    let [week, tt, ours] = [0, 0, 0];
    for (let s = 1; s <= 12; s++) {
      const a = askEveryDay(site({ seed: 900 + s, level: 80, history: 400, drift: 0.01 }));
      expect(a.days).toBe(429 - 84 - 28);
      week += a.week / 12;
      tt += a.test / 12;
      ours += a.ours / 12;
    }
    expect(week).toBeGreaterThan(0.3);
    expect(tt).toBeGreaterThan(0.1);
    expect(ours).toBeLessThan(0.05);
  });

  test('a day on which visits doubled is found, on its day or beside it', () => {
    const d = site({ seed: 5, level: 120, history: 300, after: 120, lift: 1 });
    const a = askEveryDay(d);
    const top = a.turns.reduce((x, y) => (y.by > x.by ? y : x));
    expect(Math.abs(Date.parse(top.day) - Date.parse('2025-10-28')) / 86_400_000).toBeLessThanOrEqual(3);
    expect(top.by).toBeGreaterThan(0.6);
    expect(askOne(d, '2025-10-28')).toStartWith('helped: +');
  });

  test('one release, in the words of the dashboard', () => {
    const d = site({ seed: 11, level: 60, history: 200, after: 28 });
    expect(askOne(d, '2025-07-20')).toMatch(/^(no clear change|too small to tell)/);
    expect(askOne(d, '2025-02-01')).toStartWith('too small to tell: about 9 weeks');
    expect(askOne(d, '2025-08-14')).toStartWith('too early');
    expect(askOne(d, '2024-08-14')).toBe('not in this file');
  });

  test('too few days are said, not guessed from', () => {
    expect(() => askEveryDay({ from: '2026-01-01', visits: Array(NEEDED - 1).fill(9), called: 'visits' })).toThrow(
      `needs ${NEEDED} days`,
    );
  });
});
