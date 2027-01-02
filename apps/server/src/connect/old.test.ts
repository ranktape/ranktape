import { expect, test } from 'bun:test';
import { sameClock } from './old';

test('two names of one clock are one clock, and a half-year of difference is a difference', () => {
  expect(sameClock('Asia/Kolkata', 'Asia/Calcutta')).toBe(true);
  expect(sameClock('Europe/Paris', 'Europe/Berlin')).toBe(true);
  expect(sameClock('Asia/Kolkata', 'America/New_York')).toBe(false);
  // The same in winter, an hour apart in summer.
  expect(sameClock('Europe/London', 'Africa/Accra', 2026)).toBe(false);
  expect(sameClock('Asia/Kolkata', 'Mars/Olympus')).toBe(false);
});
