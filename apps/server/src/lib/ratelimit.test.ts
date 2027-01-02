import { describe, expect, test } from 'bun:test';
import { forgetTurned, limits, RateLimiter, turnedAway } from './ratelimit';

test('a key gets its burst at once, then waits for the refill', () => {
  const r = new RateLimiter(3, 1);
  const t = 1_000_000;
  expect([r.take('a', 1, t), r.take('a', 1, t), r.take('a', 1, t)]).toEqual([true, true, true]);
  expect(r.take('a', 1, t)).toBe(false);
  expect(r.retryAfter('a')).toBe(1);
  // One token a second comes back, never more than the burst.
  expect(r.take('a', 1, t + 1000)).toBe(true);
  expect(r.take('a', 1, t + 1000)).toBe(false);
  expect([
    r.take('a', 1, t + 60_000),
    r.take('a', 1, t + 60_000),
    r.take('a', 1, t + 60_000),
    r.take('a', 1, t + 60_000),
  ]).toEqual([true, true, true, false]);
});

test('keys never share a bucket', () => {
  const r = new RateLimiter(1, 0.1);
  expect(r.take('one', 1, 0)).toBe(true);
  expect(r.take('one', 1, 0)).toBe(false);
  expect(r.take('two', 1, 0)).toBe(true);
});

test('the AI and dashboard limit: 600 at once, then 20 a second', async () => {
  const { limits } = await import('./ratelimit');
  const key = `test:${Math.random()}`;
  const t = Date.now();
  let ok = 0;
  for (let i = 0; i < 700; i++) if (limits.api.take(key, 1, t)) ok++;
  expect(ok).toBe(600);
  expect(limits.api.take(key, 1, t + 1000)).toBe(true);
});

test('has() says whether a call would get through, without using it up', () => {
  const r = new RateLimiter(2, 1);
  expect(r.has('k', 0)).toBe(true);
  expect(r.take('k', 1, 0)).toBe(true);
  expect(r.has('k', 0)).toBe(true);
  expect(r.take('k', 1, 0)).toBe(true);
  expect(r.has('k', 0)).toBe(false);
  expect(r.has('k', 1000)).toBe(true);
  expect(r.take('k', 1, 1000)).toBe(true);
});

test('a clock that steps back never locks a key out', () => {
  // A server's clock can be set back (time sync), and a test's fake clock can run an hour ahead and come
  // back. The time between two calls is then below zero, and must count as none, not as a debt of tokens that
  // takes as long to repay.
  const r = new RateLimiter(600, 20);
  const t = 1_000_000_000;
  expect(r.take('ip', 1, t + 3_600_000)).toBe(true);
  expect(r.has('ip', t)).toBe(true);
  expect(r.take('ip', 1, t)).toBe(true);
  // From the stepped-back time on, the refill runs as it should.
  for (let i = 0; i < 598; i++) r.take('ip', 1, t);
  expect(r.take('ip', 1, t)).toBe(false);
  expect(r.take('ip', 1, t + 1000)).toBe(true);
});

describe('who was told to wait', () => {
  test('is counted by limit and by caller for 24 hours, and no address is kept', () => {
    forgetTurned();
    const by = new RateLimiter(1, 0);
    by.name = 'mine';
    const now = Date.parse('2027-01-01T12:00:00Z');
    for (const who of ['203.0.113.7', '203.0.113.7', '203.0.113.7', '203.0.113.8', '203.0.113.8']) by.take(who, 1, now);
    expect(turnedAway(now)).toEqual([{ limit: 'mine', calls: 3, callers: 2 }]);
    expect(turnedAway(now + 23 * 3_600_000)).toHaveLength(1);
    expect(turnedAway(now + 25 * 3_600_000)).toEqual([]);
    forgetTurned();
  });
  test('every limit has its name', () => {
    for (const [name, by] of Object.entries(limits)) expect(by.name).toBe(name);
  });
});
