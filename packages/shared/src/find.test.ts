import { describe, expect, test } from 'bun:test';
import { findAnything, FIRST_KEYS, placeByKey, type Own } from './find';
import { FRESH, NOWHERE, QUESTIONS } from './find.questions';
import { GUIDES } from './guides';

const right = (key: string, means: string) =>
  means.split('|').some((m) => (m === '~' ? key.startsWith('numbers:') : key === m));
const own: Own = {
  pages: [
    { name: '/pricing', visitors: 90 },
    { name: '/blog/late-payment-emails', visitors: 40 },
    { name: '/', visitors: 300 },
  ],
  sources: [
    { name: 'Hacker News', visitors: 812 },
    { name: 'Google', visitors: 420 },
  ],
  countries: [{ name: 'IN', visitors: 77 }],
  sites: [{ domain: 'clipfen.com', name: 'Clipfen' }],
};
const first = (line: string, o: Own = own) => findAnything(line, o)[0];

describe('the search bar', () => {
  test('every answer the lists ask for is a place that exists', () => {
    const known = new Set(GUIDES.map((g) => g.id));
    const wrong = [...QUESTIONS, ...FRESH]
      .flatMap(([, m]) => m.split('|'))
      .filter((m) => m !== '~' && !known.has(m) && !placeByKey(m));
    expect(wrong).toEqual([]);
    expect(FIRST_KEYS.filter((k) => !placeByKey(k))).toEqual([]);
  });
  test('what people type leads where they mean', () => {
    const all = [...QUESTIONS, ...FRESH];
    const missed = all
      .filter(
        ([q, m]) =>
          !findAnything(q)
            .slice(0, 3)
            .some((f) => right(f.key, m)),
      )
      .map(([q]) => q);
    const notFirst = all.filter(([q, m]) => !right(findAnything(q)[0]?.key ?? '', m)).map(([q]) => q);
    expect(missed.length).toBeLessThanOrEqual(2);
    expect(notFirst.length).toBeLessThanOrEqual(all.length * 0.04);
  });
  test('nothing fits: nothing is shown', () => {
    expect(NOWHERE.filter((q) => findAnything(q).length)).toEqual([]);
    expect(findAnything('')).toEqual([]);
    expect(findAnything('   ')).toEqual([]);
  });
  test('a country, a date and a device are chosen on the dashboard', () => {
    expect(first('visitors from inda yesterday')!.go).toEqual({
      view: 'overview',
      filters: { country: 'IN' },
      period: 'yesterday',
    });
    expect(first('mobile users in brazil last week')!.go).toEqual({
      view: 'overview',
      filters: { country: 'BR', device: 'mobile' },
      period: '7d',
    });
    expect(first('united states')!.go.filters).toEqual({ country: 'US' });
    expect(first('india')!.count).toBe(77);
  });
  test('a screen that can be narrowed is; one that would hide it is not', () => {
    expect(first('paths from brazil')!.go).toMatchObject({ view: 'journeys', filters: { country: 'BR' } });
    // The Money screen has dates but nowhere to show a country: the dashboard has both.
    expect(first('sales from germany')!.go).toMatchObject({ view: 'overview', filters: { country: 'DE' } });
    expect(first('sales last month')!.go).toMatchObject({ view: 'revenue', period: 'lastmonth' });
  });
  test('their own pages, sources and websites', () => {
    expect(first('/pri')!.go.filters).toEqual({ page: '/pricing' });
    expect(findAnything('late payment', own).some((f) => f.label === '/blog/late-payment-emails')).toBe(true);
    expect(first('hacker news')).toMatchObject({
      count: 812,
      go: { view: 'overview', filters: { source: 'Hacker News' } },
    });
    expect(first('clipfen')!.go).toEqual({ view: 'overview', site: 'clipfen.com' });
  });
  test('"vercel" is how to connect it, until releases come: then it is what they did', () => {
    expect(first('vercle')!.key).toBe('connect-vercel');
    expect(first('vercle', { ...own, releases: true })!.key).toBe('before-after');
    expect(findAnything('vercel', { releases: true })[1]!.key).toBe('connect-vercel');
    // Who says "connect", even misspelt, means it.
    expect(first('conect vercel', { ...own, releases: true })!.key).toBe('connect-vercel');
  });
  test('one thing on a screen is ringed; a whole screen is not', () => {
    expect(first('connect stripe')!.go.guide).toBe('connect-stripe');
    expect(first('rankings')!.go.guide).toBeUndefined();
  });
  test('names are short, and every place has a way in', () => {
    const long = GUIDES.map((g) => placeByKey(g.id))
      .filter((f) => f && f.label.length > 38)
      .map((f) => f!.label);
    expect(long).toEqual([]);
  });
  test('an answer stands between two letters', () => {
    const t = performance.now();
    for (const [q] of QUESTIONS) findAnything(q, own);
    expect((performance.now() - t) / QUESTIONS.length).toBeLessThan(8);
  });
});
