import { beforeAll, beforeEach, expect, test } from 'bun:test';
import { createTeam, createUser } from '../auth/accounts';
import { db } from '../db/app';
import { count, flushUsage, forgetUsage, used } from './usage';

const JAN = Date.UTC(2027, 0, 15, 12);
let team = '';
beforeAll(async () => {
  const user = await createUser({ email: 'meters@example.com', password: 'a long enough password' });
  team = (await createTeam('Meters', user.id)).id;
});
beforeEach(async () => {
  forgetUsage();
  await db.run('DELETE FROM meters');
});

test('what is counted is known at once, before and after it is saved', async () => {
  count(team, 'keywords', 40, new Date(JAN));
  expect(await used(team, 'keywords', JAN)).toBe(40);
  await flushUsage();
  expect(await used(team, 'keywords', JAN)).toBe(40);
  count(team, 'keywords', 2, new Date(JAN));
  expect(await used(team, 'keywords', JAN)).toBe(42);
  expect(await used(team, 'looks', JAN)).toBe(0);
});

test('counting, saving and asking all at once loses nothing and counts nothing twice', async () => {
  const jobs: Promise<unknown>[] = [];
  for (let i = 0; i < 60; i++) {
    count(team, 'looks', 1, new Date(JAN));
    if (i % 7 === 0) jobs.push(flushUsage());
    if (i % 5 === 0) jobs.push(used(team, 'looks', JAN).then((n) => expect(n).toBeGreaterThan(0)));
    if (i % 11 === 0) await Bun.sleep(1);
  }
  await Promise.all(jobs);
  expect(await used(team, 'looks', JAN)).toBe(60);
  await flushUsage();
  expect(Number((await db.get<{ n: number }>("SELECT n FROM meters WHERE what = 'looks'"))!.n)).toBe(60);
});

test('one given back is not used, and the next month starts at nothing', async () => {
  count(team, 'looks', 1, new Date(JAN));
  count(team, 'looks', -1, new Date(JAN));
  await flushUsage();
  expect(await used(team, 'looks', JAN)).toBe(0);
  count(team, 'looks', 3, new Date(JAN));
  expect(await used(team, 'looks', Date.UTC(2027, 1, 1))).toBe(0);
});

test('a workspace that is gone keeps no count, and holds up nobody else’s', async () => {
  count('nobody', 'looks', 5, new Date(JAN));
  count(team, 'looks', 1, new Date(JAN));
  await flushUsage();
  expect(await used('nobody', 'looks', JAN)).toBe(0);
  expect(await used(team, 'looks', JAN)).toBe(1);
});
