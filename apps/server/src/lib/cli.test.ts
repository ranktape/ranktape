import { describe, expect, test } from 'bun:test';
import { needsAppFlag } from './cli';

describe('the setup line handed out', () => {
  test('a copy from an https server finds it alone, so the line stays short', () => {
    expect(
      needsAppFlag(
        'npx --yes --prefer-offline https://omh.example.com/cli/ranktape-0123abcd99.tgz',
        'https://omh.example.com',
      ),
    ).toBe(false);
  });

  test('a copy from plain http on this computer is told where it came from', () => {
    expect(
      needsAppFlag(
        'npx --yes --prefer-offline http://localhost:3300/cli/ranktape-0123abcd99.tgz',
        'http://localhost:3300',
      ),
    ).toBe(true);
  });

  test('the copy on npm never needs it', () => {
    expect(needsAppFlag('npx ranktape', 'https://app.ranktape.com')).toBe(false);
  });
});
