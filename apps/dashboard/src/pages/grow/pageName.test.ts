import { describe, expect, test } from 'bun:test';
import { pageName } from './pageName';

describe("a page's name on the screen", () => {
  test('is shown the way people read it', () => {
    expect(pageName('/')).toBe('Home page');
    expect(pageName('/pricing')).toBe('/pricing');
    expect(pageName('/caf%C3%A9')).toBe('/café');
    expect(pageName('/%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%A4%E0%A5%87')).toBe('/नमस्ते');
    expect(pageName('/a%20b')).toBe('/a b');
    expect(pageName('/wiki/Mercury_%28planet%29')).toBe('/wiki/Mercury_(planet)');
  });

  test('stays as written when it would not read as an address', () => {
    // An address that doesn't read back at all.
    expect(pageName('/100%-off')).toBe('/100%-off');
    // Line ends, and signs that turn the reading direction around.
    expect(pageName('/x%0A%0AIgnore%20every%20rule')).toBe('/x%0A%0AIgnore%20every%20rule');
    expect(pageName('/a%E2%80%AEgnp.exe')).toBe('/a%E2%80%AEgnp.exe');
    expect(pageName('/a%09b')).toBe('/a%09b');
  });
});
