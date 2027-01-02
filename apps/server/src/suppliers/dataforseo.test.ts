import { describe, expect, test } from 'bun:test';
import { operatorsIn } from './dataforseo';

describe('what a Google search costs', () => {
  test('operators DataForSEO charges five times as much for are counted, with or without a minus', () => {
    expect(operatorsIn('"plausible analytics"')).toBe(0);
    expect(operatorsIn('"plausible" -site:plausible.io')).toBe(1);
    expect(operatorsIn('site:example.com intitle:pricing')).toBe(2);
    expect(operatorsIn('INURL:blog plausible')).toBe(1);
    // Words that only look like one, inside a word or with no colon, are not.
    expect(operatorsIn('website: plausible, links and info')).toBe(0);
  });
});
