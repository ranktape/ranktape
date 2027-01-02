import { afterAll, beforeEach, expect, test } from 'bun:test';
import { db } from '../db/app';
import { LIMITS } from './limits';
import { budgetLeft, buy, onItsOwn, purgePool, SpendCapped, useBalance } from './spend';

const now = Date.UTC(2027, 0, 15, 12);
let bought = 0;
const ask = (question: string, cost = 0.1, most = 0.2) =>
  buy({
    supplier: 'dataforseo',
    site: null,
    what: 'test',
    question,
    keepMs: 86_400_000,
    most,
    now,
    buy: async () => ({ value: ++bought, cost }),
  });

// No balance to read in here. The real reader and budget go back at the end: the files that run after this one need them.
const reader = useBalance('dataforseo', null);
const budget = LIMITS.dataUsd;
afterAll(() => {
  useBalance('dataforseo', reader);
  LIMITS.dataUsd = budget;
});

beforeEach(async () => {
  await db.run('DELETE FROM spend');
  await db.run('DELETE FROM bought_answers');
  LIMITS.dataUsd = 4;
  bought = 0;
});

test('the same question is bought once, also when two ask at the same moment', async () => {
  const [a, b] = await Promise.all([ask('one'), ask('one')]);
  expect([a.value, b.value, bought]).toEqual([1, 1, 1]);
  expect((await ask('one')).from).toBe('pool');
  expect(await budgetLeft(now)).toBeCloseTo(3.9);
});

test('a day takes a quarter of the month at most, and nothing is bought past it', async () => {
  for (let i = 0; i < 9; i++) await ask(`q${i}`);
  expect(ask('one too many')).rejects.toThrow(SpendCapped);
  expect(bought).toBe(9);
});

test('no budget, no purchase', async () => {
  LIMITS.dataUsd = 0;
  expect(ask('anything')).rejects.toThrow('DATA_BUDGET_USD');
});

test('what the server does by itself leaves a part for whoever presses', async () => {
  LIMITS.dataUsd = 1;
  await db.run(
    "INSERT INTO spend (id, day, month, supplier, site_id, what, micros, status, at, team_id, paid, free) VALUES ('x', '2027-01-01', '2027-01', 'dataforseo', NULL, 'own:test', 700000, 'spent', 1, NULL, TRUE, FALSE)",
  );
  expect(onItsOwn(() => ask('by itself'))).rejects.toThrow('own rounds');
  expect((await ask('by hand', 0.1, 0.1)).from).toBe('bought');
});

test('a purchase that failed costs what was charged, and a kept answer goes when its time is over', async () => {
  const failed = buy({
    supplier: 'dataforseo',
    site: null,
    what: 'test',
    question: 'broken',
    keepMs: 1_000,
    most: 0.5,
    now,
    buy: async () => Promise.reject(Object.assign(new Error('no'), { cost: 0 })),
  });
  expect(failed).rejects.toThrow('no');
  await failed.catch(() => {});
  expect(await budgetLeft(now)).toBe(4);
  await ask('kept');
  await purgePool(now + 2 * 86_400_000);
  expect(await db.all('SELECT key FROM bought_answers')).toEqual([]);
});
