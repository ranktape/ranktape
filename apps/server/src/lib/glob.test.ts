import { describe, expect, test } from 'bun:test';
import { compileGlob, globMatch, globSet, keyPagesProblem } from './glob';
import { globToRegex } from './http';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

const match = (glob: string, text: string) => globMatch(compileGlob(glob), text);

describe('page patterns', () => {
  test('the everyday ones', () => {
    expect(match('/admin/*', '/admin/users')).toBe(true);
    expect(match('/admin/*', '/admin/users/7')).toBe(false);
    expect(match('/admin/**', '/admin/users/7')).toBe(true);
    expect(match('/thank-you', '/thank-you')).toBe(true);
    expect(match('/thank-you', '/thank-you/x')).toBe(false);
    expect(match('*.pdf', 'report.pdf')).toBe(true);
    expect(match('**/preview/*', '/a/b/preview/x')).toBe(true);
    expect(match('/docs/*/edit', '/docs/intro/edit')).toBe(true);
    expect(match('/p?', '/p1')).toBe(true);
    expect(match('/p?', '/p')).toBe(false);
    expect(match('**', '')).toBe(true);
    expect(match('/a***b', '/a/x/b')).toBe(true);
  });

  test('agrees with the old regular expression on thousands of random patterns', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pick = (alphabet: string, len: number) =>
      Array.from({ length: len }, () => alphabet[rnd(alphabet.length)]).join('');
    for (let i = 0; i < 6000; i++) {
      const glob = pick('ab/*?*', 1 + rnd(8));
      const text = pick('ab/', rnd(9));
      expect([glob, text, match(glob, text)]).toEqual([glob, text, new RegExp(globToRegex(glob)).test(text)]);
    }
  });

  test('a pattern made to be slow answers at once', () => {
    const took = stopwatch();
    const hidden = globSet(Array.from({ length: 50 }, () => '/' + '*a'.repeat(90) + '*b'));
    for (let i = 0; i < 200; i++) expect(hidden('/' + 'a'.repeat(499))).toBe(false);
    expect(took()).toBeLessThan(1500);
  });

  test('a real list still works next to a slow one', () => {
    const hidden = globSet(['/admin/**', '/' + '*a'.repeat(90) + '*b']);
    expect(hidden('/admin/x/y')).toBe(true);
    expect(hidden('/pricing')).toBe(false);
  });
});

describe('the key pages setting', () => {
  test('ordinary lists pass', () => {
    for (const ok of ['pricing|checkout|signup|demo', 'plans?|sign-?up', '^/(buy|order)', 'précios|kasse', ''])
      expect(keyPagesProblem(ok)).toBeNull();
  });
  test('anything that could be slow or broken is turned away', () => {
    for (const bad of [
      '(a+)+$',
      'a*b',
      'a{1,9}',
      '\\d+',
      '[a-z]',
      'a?a?a?a?a?aaaaa',
      '(a|b)?',
      '(pricing',
      'x'.repeat(301),
    ])
      expect(keyPagesProblem(bad)).not.toBeNull();
  });
});
