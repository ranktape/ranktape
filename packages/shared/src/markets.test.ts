import { expect, test } from 'bun:test';
import { market, MARKETS, marketWords, US } from './markets';

test('a market is a country, a language and Google’s own number for the place', () => {
  expect(US).toMatchObject({ location: 2840, language: 'en' });
  expect(market('in')).toMatchObject({ location: 2356, language: 'en', name: 'India' });
  expect(market('IN', 'hi')).toMatchObject({ location: 2356, language: 'hi', languageName: 'Hindi' });
  // Not spoken there in our data: the country's own, never a mix nobody can look up.
  expect(market('FR', 'en')).toMatchObject({ location: 2250, language: 'fr' });
  expect(market('XX')).toBeNull();
});

test('it is said in words', () => {
  expect(marketWords(US)).toBe('Google in the United States, in English');
  expect(marketWords(market('IN')!)).toBe('Google in India, in English');
});

test('no country is there twice, and each has a language', () => {
  expect(new Set(MARKETS.map((m) => m.country)).size).toBe(MARKETS.length);
  expect(MARKETS.every((m) => m.languages.length > 0 && m.location > 2000 && m.location < 3000)).toBe(true);
});
