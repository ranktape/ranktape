import { afterAll, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-pageone-'));
const { db } = await import('../db/app');
const { countPage, livePageOne, quarterOf } = await import('./pageone');

const at = (day: string) => Date.parse(`${day}T09:00:00Z`);
/** Ten results: this many calculators, and articles below them. */
const page = (tools: number, of = 10) =>
  Array.from({ length: of }, (_, i) =>
    i < tools
      ? { url: `https://a${i}.example/fee-calculator`, title: 'Fee Calculator' }
      : { url: `https://b${i}.example/blog/fees`, title: 'How late fees work' },
  );
const rows = () =>
  db.all<{ quarter: string; sign: string; what: string; n: number }>(
    'SELECT quarter, sign, what, n FROM page_one ORDER BY quarter, sign, what',
  );

beforeEach(() => db.run('DELETE FROM page_one'));
afterAll(() => db.run('DELETE FROM page_one'));

test('one page one is counted by its sign: how many tools stood on it, and what else. No search, no website', async () => {
  expect(await countPage('late fee calculator', page(4), 'en', at('2026-12-26'))).toBe(true);
  expect(await countPage('Loan Calculator', page(1), 'en', at('2026-12-27'))).toBe(true);
  expect((await rows()).map((r) => ({ ...r }))).toEqual([
    { quarter: '2026-Q4', sign: 'calculator', what: 'guide', n: 15 },
    { quarter: '2026-Q4', sign: 'calculator', what: 'searches', n: 2 },
    { quarter: '2026-Q4', sign: 'calculator', what: 'tool', n: 5 },
    { quarter: '2026-Q4', sign: 'calculator', what: 'tools3', n: 1 },
  ]);
});

test('a website that looks at the same search every week counts once a quarter', async () => {
  const first = at('2026-10-05');
  expect(await countPage('late fee calculator', page(4), 'en', first)).toBe(true);
  expect(await countPage('late fee calculator', page(4), 'en', at('2026-10-12'), [first])).toBe(false);
  expect(await countPage('late fee calculator', page(4), 'en', at('2027-01-04'), [first, at('2026-10-12')])).toBe(true);
  expect((await rows()).filter((r) => r.what === 'searches').map((r) => [r.quarter, r.n])).toEqual([
    ['2026-Q4', 1],
    ['2027-Q1', 1],
  ]);
});

test("another language, or a page that wasn't read whole, isn't counted", async () => {
  expect(await countPage('late fee calculator', page(4), 'hi', at('2026-12-26'))).toBe(false);
  expect(await countPage('late fee calculator', page(4, 7), 'en', at('2026-12-26'))).toBe(false);
  expect(await rows()).toEqual([]);
});

test('sixty of a sign are enough to go by; until this quarter has them, the last one is used', async () => {
  const many = (n: number, tools: number, day: string) =>
    Promise.all(Array.from({ length: n }, (_, i) => countPage(`fee ${i} calculator`, page(tools), 'en', at(day))));
  await many(59, 4, '2026-11-02');
  expect(await livePageOne(at('2026-12-26'))).toEqual({});
  await many(1, 4, '2026-11-02');
  expect(await livePageOne(at('2026-12-26'))).toEqual({
    calculator: { searches: 60, tools3: 60, templates3: 0, kinds: { tool: 240, guide: 360 } },
  });
  // January has begun: ten looks say too little, so October to December still speak.
  await many(10, 0, '2027-01-04');
  expect((await livePageOne(at('2027-01-10'))).calculator!.tools3).toBe(60);
  await many(50, 0, '2027-01-20');
  expect(await livePageOne(at('2027-01-21'))).toEqual({
    calculator: { searches: 60, tools3: 0, templates3: 0, kinds: { guide: 600 } },
  });
  // Two quarters back is too long ago.
  expect(await livePageOne(at('2027-07-01'))).toEqual({});
});

test('the quarters are the calendar’s, in UTC', () => {
  expect(['2026-01-01', '2026-03-31', '2026-04-01', '2026-12-31'].map((d) => quarterOf(at(d)))).toEqual([
    '2026-Q1',
    '2026-Q1',
    '2026-Q2',
    '2026-Q4',
  ]);
});
