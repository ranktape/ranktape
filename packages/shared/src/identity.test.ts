import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cleanTraits, cleanUserId, emailKey, identityLabel, rolesOfTraits, USER_KEY_RE, userKey } from './identity';

// An independent SHA-256 (Node's), so a mistake in ours can't agree with itself.
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('fingerprints', () => {
  test("a user's fingerprint is SHA-256 of 'omh-user|' and their id, the same every time, never the id", async () => {
    const k = await userKey('user_42');
    expect(k).toBe(sha('omh-user|user_42'));
    expect(k).toMatch(USER_KEY_RE);
    expect(await userKey('user_42')).toBe(k);
    expect(await userKey('user_43')).not.toBe(k);
    expect(await userKey('ünïcode@x.io')).toBe(sha('omh-user|ünïcode@x.io'));
  });

  test("an email's fingerprint ignores case and spaces around it, so a buyer's email finds the signed-in user", async () => {
    expect(await emailKey('  Asha@Example.com ')).toBe(sha('email|asha@example.com'));
    expect(await emailKey('asha@example.com')).toBe(await emailKey('ASHA@example.COM'));
  });

  test('a box is tied to one fingerprint', () => {
    expect(new TextDecoder().decode(identityLabel('ab'.repeat(32)))).toBe(`omh-id-v1|${'ab'.repeat(32)}`);
  });
});

describe('what an id and its details are cut to', () => {
  test('an id is trimmed, and refused when it has spaces, is empty or is too long', () => {
    expect(cleanUserId('  user_42 ')).toBe('user_42');
    expect(cleanUserId(42)).toBe('42');
    expect(cleanUserId('a@b.co|x:y+z-1')).toBe('a@b.co|x:y+z-1');
    for (const bad of ['', '   ', 'two words', 'x'.repeat(129), null, undefined, {}, ['a']])
      expect(cleanUserId(bad)).toBeNull();
  });

  test('details: plain values only, names to 40 and values to 200 characters, at most 20', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(cleanTraits(many))).toHaveLength(20);
    expect(cleanTraits({ ['n'.repeat(50)]: 'v'.repeat(300), obj: { a: 1 }, nil: null, fn: () => 1, ok: true })).toEqual(
      { ['n'.repeat(40)]: 'v'.repeat(200), ok: 'true' },
    );
    expect(cleanTraits(null)).toEqual({});
    expect(cleanTraits('plan=pro')).toEqual({});
  });

  test('details never go over 8,000 bytes, even in letters that take 3 bytes each, so a box always fits in one hit', () => {
    const big = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, '€'.repeat(200)]));
    const kept = cleanTraits(big);
    expect(new TextEncoder().encode(JSON.stringify(kept)).length).toBeLessThanOrEqual(8000);
    expect(Object.keys(kept).length).toBeGreaterThan(5);
    expect(Object.keys(kept).length).toBeLessThan(20);
  });

  test('roles come from the usual names, lower case, split on commas', () => {
    expect(rolesOfTraits({ Role: 'Admin, Seller' })).toEqual(['admin', 'seller']);
    expect(rolesOfTraits({ 'user-type': 'buyer' })).toEqual(['buyer']);
    expect(rolesOfTraits({ type: 'x', role: 'owner' })).toEqual(['owner']);
    expect(rolesOfTraits({ plan: 'pro' })).toEqual([]);
  });
});
