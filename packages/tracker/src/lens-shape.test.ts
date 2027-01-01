import { expect, test } from 'bun:test';
import {
  clickWords,
  lensDataUrl,
  lensEnd,
  leaveMarks,
  leftWords,
  reachAt,
  reachWords,
  readLensHash,
  thingName,
} from './lens-shape';

const TOKEN = `site1.user1.${(1_900_000_000).toString(36)}.${'a'.repeat(32)}`;

test('the address gives the token and the dates; anything else gives nothing', () => {
  expect(readLensHash(`#omh-lens=${TOKEN}&omh-p=7d`)).toEqual({ token: TOKEN, period: '7d' });
  expect(readLensHash(`#omh-lens=${TOKEN}`)).toEqual({ token: TOKEN, period: '30d' });
  expect(readLensHash(`#omh-lens=${TOKEN}&omh-p=forever`)!.period).toBe('30d');
  expect(readLensHash('#omh-lens=short')).toBeNull();
  expect(readLensHash('#pricing')).toBeNull();
});

test("a token's end is read from the token, and an odd token has none", () => {
  expect(lensEnd(TOKEN)).toBe(1_900_000_000_000);
  expect(lensEnd('a.b')).toBe(0);
  expect(lensEnd('a.b.NOT-36.c')).toBe(0);
});

test('the numbers are read next to where visits are sent, and nowhere else', () => {
  expect(lensDataUrl('https://app.test/api/event', TOKEN)).toBe(`https://app.test/api/lens/${TOKEN}`);
  expect(lensDataUrl('https://shop.test/x7k/e', TOKEN)).toBe(`https://shop.test/x7k/l?t=${TOKEN}`);
  expect(lensDataUrl('https://elsewhere.test/collect', TOKEN)).toBe('');
});

test('how far people read, between the measured tenths, in words that claim no more than the numbers', () => {
  const reached = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0];
  expect(reachAt(reached, 0)).toBe(100);
  expect(reachAt(reached, 1)).toBe(0);
  expect(reachAt(reached, 0.25)).toBeCloseTo(75);
  expect(reachAt(reached, 7)).toBe(0);
  expect(reachAt([], 0.5)).toBe(0);
  expect(reachWords(70, 9)).toBe('Too few visits to tell');
  expect(reachWords(100, 50)).toBe('Everyone sees this');
  expect(reachWords(72, 50)).toBe('7 in 10 get this far');
  expect(reachWords(3, 50)).toBe('Almost nobody gets this far');
});

test('leaving: small numbers stay counts, and only the tenths someone left from are marked', () => {
  expect(leftWords(12, 3)).toEqual({ big: '3 of 12', rest: 'left your site from here' });
  expect(leftWords(200, 50).big).toBe('25%');
  expect(leaveMarks([0, 2, 0, 4])).toEqual({
    marks: [
      { t: 1, n: 2, share: 0.5 },
      { t: 3, n: 4, share: 1 },
    ],
    most: 3,
  });
  expect(leaveMarks([0, 0])).toEqual({ marks: [], most: -1 });
});

test('a clicked thing has a plain name, never a line of code', () => {
  expect(thingName('Buy now', 'main > button.cta')).toBe('Buy now');
  expect(thingName('', 'main > h2.title')).toBe('A headline');
  expect(thingName('', 'div > a.x')).toBe('A link');
  expect(thingName('', 'div > span.z')).toBe('This spot');
  expect(clickWords({ clicks: 1, rage: 0, dead: 0 })).toBe('1 click');
  expect(clickWords({ clicks: 1200, rage: 3, dead: 1 })).toBe('1.2k clicks · 3 angry · 1 did nothing');
});
