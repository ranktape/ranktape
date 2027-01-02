import { expect, test } from 'bun:test';
import { kindOf, stoodStill, working } from './load';

const hold = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

test('when one sum stops the whole server, how long and what it was doing are remembered', async () => {
  await Bun.sleep(600);
  const from = Date.now();
  const other = working('GET /api/me');
  const done = working('GET /api/sites/…/ai/ghosts');
  hold(1900);
  // Finished before anyone could look: it is still named.
  done();
  await Bun.sleep(700);
  other();
  // Only since this test began: in the whole run, another test's sums may have held it up for longer.
  const after = stoodStill(Date.now(), Date.now() - from);
  expect(after.times).toBe(1);
  expect(after.worstMs).toBeGreaterThanOrEqual(1000);
  expect(after.doing).toEqual(['GET /api/me', 'GET /api/sites/…/ai/ghosts']);
  expect(after.worstMinAgo).toBe(0);
  // A day later it is forgotten.
  expect(stoodStill(Date.now() + 25 * 3_600_000)).toEqual({ times: 0, worstMs: 0, worstMinAgo: null, doing: [] });
}, 10_000);

test('ordinary work, however much of it, is not standing still', async () => {
  const before = stoodStill().times;
  for (let i = 0; i < 12; i++) {
    const done = working('GET /api/me');
    hold(60);
    await Bun.sleep(5);
    done();
  }
  expect(stoodStill().times).toBe(before);
});

test('an address is named by its kind, never by whose it is', () => {
  expect(kindOf('GET', '/api/sites/tcy9fxkskaaz/ai/ghosts?period=30d')).toBe('GET /api/sites/…/ai/ghosts');
  expect(kindOf('GET', '/api/icon/acme.com')).toBe('GET /api/icon/…');
  expect(kindOf('POST', '/api/event')).toBe('POST /api/event');
  expect(kindOf('GET', '/s/abcdefghijklmnopqrstuvwxyzabcdef')).toBe('GET /s/…');
});
