import { describe, expect, test } from 'bun:test';
import { asPeopleSay, judgeShip } from './shipcheck';

type N = { clicks: number; views: number; visits: number; ai: number; sales: number };
const n = (views: number, clicks = 0, visits = 0, sales = 0, ai = 0): N => ({ views, clicks, visits, ai, sales });
const seen = { google: 'Search Console', visits: true };

/** clipfen.com in October: 22 free tools brought two thirds of Google's views. */
function clipfen(): Map<string, N> {
  const m = new Map<string, N>();
  for (let i = 0; i < 22; i++) m.set(`/tools/tool-${i}`, n(100, 4, 3));
  m.set('/', n(800, 40, 30, 2));
  m.set('/pricing', n(300, 10, 8, 1));
  return m;
}

describe('Ship Check', () => {
  test("clipfen's release: removing the 22 tools is a stop, in the words its owner needed", () => {
    const v = judgeShip({ removed: ['/tools/*'] }, clipfen(), seen);
    expect(v.verdict).toBe('stop');
    expect(v.say).toBe('Stop. This update removes 22 pages that bring 2 of every 3 Google views.');
    expect(v.share.google_views).toBe(0.667);
    expect(v.pages.length).toBe(22);
    expect(v.next).toContain('permanent redirect (301)');
  });

  test('the same pages, listed by what the site keeps after the release, give the same answer', () => {
    const v = judgeShip({ after: ['/', '/pricing', '/blog/*'] }, clipfen(), seen);
    expect([v.verdict, v.pages.length]).toEqual(['stop', 22]);
  });

  test('moving them with redirects is careful, not stop; moving without one counts as removing', () => {
    const moved = [...clipfen().keys()]
      .filter((p) => p.startsWith('/tools/'))
      .map((p) => ({ from: p, to: p.replace('/tools/', '/t/') }));
    const careful = judgeShip({ moved }, clipfen(), seen);
    expect(careful.verdict).toBe('careful');
    expect(careful.say).toBe(
      'Careful. Pages that bring 2 of every 3 Google views move to new addresses: each needs a permanent redirect (301).',
    );
    const lost = judgeShip({ moved: moved.map((m) => ({ ...m, redirect: false })) }, clipfen(), seen);
    expect(lost.verdict).toBe('stop');
  });

  test('a page that led to a sale is a stop, however few views it has', () => {
    const v = judgeShip(
      { removed: ['/pricing/'] },
      new Map([
        ['/', n(10_000, 100, 90)],
        ['/pricing', n(10, 0, 1, 1)],
      ]),
      seen,
    );
    expect(v.verdict).toBe('stop');
    expect(v.say).toBe(
      'Stop. This update removes 1 page that brings 1 in 91 visits from search, and 1 sale in 28 days.',
    );
  });

  test('a small page is a go; a few percent is careful; rewriting the main pages is careful', () => {
    const site = new Map([
      ['/', n(900, 50, 40)],
      ['/old', n(10)],
      ['/guide', n(90, 2, 2)],
    ]);
    expect(judgeShip({ removed: ['https://clipfen.com/old?x=1'] }, site, seen).verdict).toBe('go');
    const some = judgeShip({ removed: ['/guide'] }, site, seen);
    expect([some.verdict, some.say]).toEqual([
      'careful',
      'Careful. This update removes 1 page that brings 1 in 11 Google views.',
    ]);
    const rewrite = judgeShip({ changed: ['/'] }, site, seen);
    expect(rewrite.verdict).toBe('careful');
    expect(rewrite.say).toContain('Keep the words people search for');
  });

  test("a page we know nothing of brings nothing we can see; with no numbers at all we say we can't tell", () => {
    expect(judgeShip({ removed: ['/never-seen'] }, clipfen(), seen)).toMatchObject({
      verdict: 'go',
      say: 'Go. The 1 page this update removes brings nothing we can see.',
    });
    expect(judgeShip({ removed: ['/x'] }, new Map(), { google: null, visits: false }).verdict).toBe('unknown');
  });

  test('visits from search count when Google has no numbers', () => {
    const v = judgeShip(
      { removed: ['/a'] },
      new Map([
        ['/a', n(0, 0, 50)],
        ['/b', n(0, 0, 50)],
      ]),
      { google: null, visits: true },
    );
    expect([v.verdict, v.say]).toEqual([
      'stop',
      'Stop. This update removes 1 page that brings 1 of every 2 visits from search.',
    ]);
  });

  test('shares as people say them', () => {
    expect(asPeopleSay(0.66)).toBe('2 of every 3');
    expect(asPeopleSay(0.25)).toBe('1 of every 4');
    expect(asPeopleSay(0.8)).toBe('4 of every 5');
    expect(asPeopleSay(0.1)).toBe('1 in 10');
    expect(asPeopleSay(0.97)).toBe('almost all');
  });
});
